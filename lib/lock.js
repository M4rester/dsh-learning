/**
 * Межпроцессная защита изменений `learning/` и очередь изменений внутри процесса.
 * Блокировка — файл `learning/.lock` (O_EXCL), владелец поддерживает heartbeat.
 * Короткоживущий `.lock.reap` сериализует восстановление устаревшего основного lock.
 */
import { mkdir, open, readFile, stat, unlink, utimes } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const queues = new Map()
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const OWNER_WRITE_GRACE_MS = 2_000
const GUARD_STALE_CAP_MS = 5_000

const DEFAULTS = {
  /** Сколько ждать освобождения чужой блокировки. */
  waitMs: 15_000,
  /** Владелец, не обновлявший heartbeat дольше этого срока, считается потерявшим lock. */
  staleMs: 120_000,
  /** Пауза между попытками занять файл. */
  retryMs: 40,
}

// Windows может временно вернуть EPERM/EBUSY, пока другой процесс удаляет или открывает файл.
// На других платформах EACCES/EPERM почти всегда означают реальную проблему прав.
const isTransient = error => error?.code === 'EBUSY'
  || (process.platform === 'win32' && (error?.code === 'EPERM' || error?.code === 'EACCES'))
const ACCESS_RETRY_MS = 3_000

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function ownerText(token) {
  return JSON.stringify({
    pid: process.pid,
    token,
    createdAt: new Date().toISOString(),
  }) + '\n'
}

function parseOwner(raw) {
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

async function readOwner(path) {
  try {
    return parseOwner(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function readOwnLock(path, token) {
  const owner = await readOwner(path)
  return owner?.token === token ? owner : null
}

async function createExclusive(path, token) {
  const handle = await open(path, 'wx')
  try {
    await handle.writeFile(ownerText(token), 'utf8')
  } finally {
    await handle.close()
  }
}

/**
 * Удалить lock, если он устарел. Для основного lock вызывается под guard;
 * для guard — короткая best-effort попытка. true означает «можно повторить open».
 */
async function tryReapStaleLock(path, staleMs, { guarded = false } = {}) {
  let info
  try {
    info = await stat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return true
    if (isTransient(error)) return false
    throw error
  }
  const raw = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return undefined
    if (isTransient(error)) return null
    throw error
  })
  if (raw === undefined) return true
  if (raw === null) return false
  const owner = parseOwner(raw)
  const age = Date.now() - info.mtimeMs
  const dead = owner !== null && !processAlive(owner.pid) && age > OWNER_WRITE_GRACE_MS
  const stale = age > staleMs || dead
  if (!stale) return false
  if (guarded) {
    try { await unlink(path) } catch (error) {
      if (error.code === 'ENOENT') return true
      if (isTransient(error)) return false
      throw error
    }
    return true
  }
  // Без guard основной владелец мог заменить файл между чтением и удалением.
  // Поэтому удаляем только при неизменном содержимом; это защита от обычной замены,
  // а не полноценная атомарная CAS-операция. Guard нужен именно для основного lock.
  const againRaw = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return undefined
    if (isTransient(error)) return null
    throw error
  })
  if (againRaw === undefined) return true
  if (againRaw === null) return false
  if (againRaw !== raw) return true
  try { await unlink(path) } catch (error) {
    if (error.code === 'ENOENT') return true
    if (isTransient(error)) return false
    throw error
  }
  return true
}

async function acquireGuard(mainPath, options, deadline) {
  const guardPath = `${mainPath}.reap`
  const staleMs = Math.min(options.staleMs ?? DEFAULTS.staleMs, GUARD_STALE_CAP_MS)
  const retryMs = options.retryMs ?? DEFAULTS.retryMs
  let busySince = null
  for (;;) {
    const token = randomUUID()
    let busy = false
    try {
      await createExclusive(guardPath, token)
      return { path: guardPath, token }
    } catch (error) {
      if (error.code !== 'EEXIST') {
        if (isTransient(error)) {
          busy = true
          busySince ??= Date.now()
          if (Date.now() - busySince > ACCESS_RETRY_MS) {
            throw new Error(`Нет доступа к папке learning для блокировки (код ${error.code || 'access'}). Проверьте права на папку.`)
          }
        }
        else throw error
      }
    }
    if (!busy && await tryReapStaleLock(guardPath, staleMs)) continue
    if (Date.now() >= deadline) throw new Error('Не удалось получить блокировку папки learning: другая операция ещё выполняется. Повторите позже.')
    await sleep(Math.min(retryMs + Math.floor(Math.random() * retryMs), 250))
  }
}

async function releaseLock(path, token, waitMs = 2_000) {
  const deadline = Date.now() + waitMs
  for (;;) {
    let raw
    try {
      raw = await readFile(path, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return
      if (isTransient(error) && Date.now() < deadline) { await sleep(20); continue }
      if (isTransient(error)) throw new Error('Не удалось освободить блокировку папки learning: нет доступа к файлу блокировки.')
      throw error
    }
    let owner
    try { owner = JSON.parse(raw) } catch { return }
    if (owner?.token !== token) return
    try {
      await unlink(path)
      return
    } catch (error) {
      if (error.code === 'ENOENT') return
      if (isTransient(error) && Date.now() < deadline) { await sleep(20); continue }
      if (isTransient(error)) throw new Error('Не удалось освободить блокировку папки learning: нет доступа к файлу блокировки.')
      throw error
    }
  }
}

async function acquireMain(path, options, deadline) {
  const staleMs = options.staleMs ?? DEFAULTS.staleMs
  const retryMs = options.retryMs ?? DEFAULTS.retryMs
  const token = randomUUID()
  let busySince = null
  for (;;) {
    const guard = await acquireGuard(path, options, deadline)
    try {
      let busy = false
      try {
        await createExclusive(path, token)
        return { token, path }
      } catch (error) {
        if (error.code !== 'EEXIST') {
          if (isTransient(error)) {
            busy = true
            busySince ??= Date.now()
            if (Date.now() - busySince > ACCESS_RETRY_MS) {
              throw new Error(`Нет доступа к папке learning для блокировки (код ${error.code || 'access'}). Проверьте права на папку.`)
            }
          }
          else throw error
        }
      }
      if (!busy && await tryReapStaleLock(path, staleMs, { guarded: true })) continue
    } finally {
      await releaseLock(guard.path, guard.token)
    }
    if (Date.now() >= deadline) throw new Error('Не удалось получить блокировку папки learning: другая операция ещё выполняется. Повторите позже.')
    await sleep(Math.min(retryMs + Math.floor(Math.random() * retryMs), 250))
  }
}

async function releaseMain(path, token, options) {
  const deadline = Date.now() + (options.waitMs ?? DEFAULTS.waitMs)
  let guard
  try {
    guard = await acquireGuard(path, options, deadline)
  } catch {
    // Без guard нельзя безопасно удалять общий main lock: он останется до reap по heartbeat/TTL.
    return
  }
  try {
    await releaseLock(path, token)
  } finally {
    if (guard) await releaseLock(guard.path, guard.token)
  }
}

function startHeartbeat(path, token, options) {
  const staleMs = options.staleMs ?? DEFAULTS.staleMs
  const heartbeatMs = options.heartbeatMs ?? Math.max(10, Math.min(30_000, Math.floor(staleMs / 4)))
  if (heartbeatMs <= 0) return () => {}
  const timer = setInterval(() => {
    void (async () => {
      try {
        if (!(await readOwnLock(path, token))) return
        const now = new Date()
        await utimes(path, now, now)
      } catch {
        // Потеря heartbeat не должна ронять текущую операцию; следующий владелец увидит lock устаревшим.
      }
    })()
  }, heartbeatMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

async function withFileLock(dir, fn, options) {
  const waitMs = options.waitMs ?? DEFAULTS.waitMs
  await mkdir(dir, { recursive: true })
  const path = join(dir, '.lock')
  const deadline = Date.now() + waitMs
  const main = await acquireMain(path, options, deadline)
  const stopHeartbeat = startHeartbeat(path, main.token, options)
  try {
    return await fn()
  } finally {
    stopHeartbeat()
    await releaseMain(path, main.token, options)
  }
}

/**
 * Выполнить изменение одной папки по очереди: сначала внутри процесса, затем через файловую блокировку.
 * Вложенный вызов для той же папки не поддерживается: это ожидание своего же lock.
 */
export function locked(dir, fn, options = {}) {
  const previous = queues.get(dir) ?? Promise.resolve()
  const run = previous.then(() => withFileLock(dir, fn, options))
  const tail = run.catch(() => {})
  queues.set(dir, tail)
  void tail.finally(() => {
    if (queues.get(dir) === tail) queues.delete(dir)
  })
  return run
}
