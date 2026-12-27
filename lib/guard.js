import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { homedir, hostname, networkInterfaces } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const PROTECTED_REASON = dataDir =>
  `Файлы обучения (${dataDir}) изменяет только плагин через learn_*; файловые инструменты не могут их менять. Чтение разрешено.`
const UNRESOLVED_REASON = 'Не удалось определить путь для проверки защиты данных обучения; вызов отклонён.'
const realpathNative = realpathSync.native ?? realpathSync
const WHITE_SPACE = /\p{White_Space}/u

const BEGIN_PATCH = '*** Begin Patch'
const END_PATCH = '*** End Patch'
const END_OF_FILE = '*** End of File'
const MOVE = '*** Move to: '
const ADD = '*** Add File: '
const DELETE = '*** Delete File: '
const UPDATE = '*** Update File: '
const LOCAL_HOSTS = new Set([
  'localhost', '127.0.0.1', hostname().toLowerCase(), hostname().split('.')[0].toLowerCase(),
])
for (const entries of Object.values(networkInterfaces())) {
  for (const entry of entries ?? []) {
    const address = entry?.address?.toLowerCase()
    if (!address) continue
    LOCAL_HOSTS.add(address)
    if (address.includes(':')) LOCAL_HOSTS.add(`[${address}]`)
  }
}

function trimUnicode(value) {
  let start = 0
  let end = value.length
  while (start < end && WHITE_SPACE.test(value.charAt(start))) start++
  while (end > start && WHITE_SPACE.test(value.charAt(end - 1))) end--
  return value.slice(start, end)
}

function trimEndUnicode(value) {
  let end = value.length
  while (end > 0 && WHITE_SPACE.test(value.charAt(end - 1))) end--
  return value.slice(0, end)
}

function normalizeWindowsPath(value) {
  if (process.platform !== 'win32') return value
  let path = value
  if (path.startsWith('\\\\?\\UNC\\')) path = '\\\\' + path.slice(8)
  else if (path.startsWith('\\\\?\\')) path = path.slice(4)
  else if (path.startsWith('\\\\.\\')) path = path.slice(4)
  const share = /^\\\\([^\\]+)\\([A-Za-z])\$(?:\\|$)(.*)$/.exec(path)
  if (share && LOCAL_HOSTS.has(share[1].toLowerCase())) {
    return `${share[2].toUpperCase()}:\\${share[3]}`
  }
  return path
}

function expandHome(value) {
  if (value === '~' || value.startsWith('~/') || (process.platform === 'win32' && value.startsWith('~\\'))) {
    return `${homedir()}${value.slice(1)}`
  }
  return value
}

function realPathLoose(target, seen = new Set()) {
  const absolute = normalizeWindowsPath(resolve(target))
  if (seen.has(absolute)) return null
  seen.add(absolute)
  try {
    return normalizeWindowsPath(realpathNative(absolute))
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return null
    try {
      if (lstatSync(absolute).isSymbolicLink()) {
        const link = readlinkSync(absolute)
        const next = normalizeWindowsPath(isAbsolute(link) ? link : resolve(dirname(absolute), link))
        return realPathLoose(next, seen)
      }
    } catch { /* путь отсутствует */ }
    const parent = dirname(absolute)
    if (parent === absolute) return null
    const realParent = realPathLoose(parent, seen)
    return realParent === null ? null : join(realParent, basename(absolute))
  }
}

function isInside(parent, child) {
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value
  const path = relative(normalize(parent), normalize(child))
  return path === '' || (!path.startsWith('..' + sep) && path !== '..' && !isAbsolute(path))
}

function isDirectory(path) {
  if (!path || !isAbsolute(path)) return false
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function patchTargets(input) {
  if (typeof input !== 'string') return null
  const lines = input.split(/\r?\n/u).map(line => line.replace(/\r$/u, ''))
  const targets = []
  let kind = null
  let ended = false
  let hasHunk = false
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index]
    const last = index === lines.length - 1
    const header = kind === 'update' && !last ? trimEndUnicode(raw) : trimUnicode(raw)
    if (ended) continue
    if (header === BEGIN_PATCH) continue
    if (header === END_PATCH) {
      ended = true
      continue
    }
    if (header.startsWith(ADD)) {
      targets.push(header.slice(ADD.length))
      kind = 'add'
      hasHunk = false
      continue
    }
    if (header.startsWith(DELETE)) {
      targets.push(header.slice(DELETE.length))
      kind = 'delete'
      hasHunk = false
      continue
    }
    if (header.startsWith(UPDATE)) {
      targets.push(header.slice(UPDATE.length))
      kind = 'update'
      hasHunk = false
      continue
    }
    if (kind === 'update') {
      const text = trimEndUnicode(raw)
      if (!hasHunk && text.startsWith(MOVE)) {
        targets.push(text.slice(MOVE.length))
        continue
      }
      if (text === '@@' || text.startsWith('@@ ')) {
        hasHunk = true
        continue
      }
      if (text === END_OF_FILE) continue
    }
  }
  if (targets.length === 0 || targets.some(target => !target.trim())) return null
  return targets
}

function sessionPaths(ctx, exec, dataDir) {
  const session = exec.agent?.session
  const headerCwd = typeof session?.header?.cwd === 'string' && session.header.cwd
    ? normalizeWindowsPath(session.header.cwd) : null
  let recordedCwd = null
  try {
    const service = ctx.get?.('workingDirectory') ?? ctx.workingDirectory
    if (service && typeof service.get === 'function') {
      const cwd = service.get(session)
      if (typeof cwd === 'string' && cwd) recordedCwd = normalizeWindowsPath(cwd)
    }
  } catch { /* сервис недоступен — используем исходный каталог сессии */ }
  const relativeBase = isDirectory(recordedCwd) ? recordedCwd : (isDirectory(headerCwd) ? headerCwd : null)
  const protectedDirs = new Set()
  if (isAbsolute(dataDir)) {
    protectedDirs.add(normalizeWindowsPath(resolve(dataDir)))
  } else {
    for (const base of [recordedCwd, headerCwd]) {
      if (base && isAbsolute(base)) protectedDirs.add(normalizeWindowsPath(resolve(base, dataDir)))
    }
  }
  return { relativeBase, protectedDirs: [...protectedDirs] }
}

function targetState(target, paths) {
  if (typeof target !== 'string' || !target.trim()) return 'unresolved'
  const expanded = normalizeWindowsPath(expandHome(target))
  let absolute
  if (isAbsolute(expanded)) absolute = normalizeWindowsPath(resolve(expanded))
  else if (paths.relativeBase) absolute = normalizeWindowsPath(resolve(paths.relativeBase, expanded))
  else return 'unresolved'
  if (paths.protectedDirs.length === 0) return 'unresolved'
  for (const directory of paths.protectedDirs) {
    if (isInside(directory, absolute)) return 'protected'
  }
  const realTarget = realPathLoose(absolute)
  if (!realTarget) return 'unresolved'
  for (const directory of paths.protectedDirs) {
    const realDirectory = realPathLoose(directory)
    if (!realDirectory) return 'unresolved'
    if (isInside(realDirectory, realTarget)) return 'protected'
  }
  return null
}

export function learningGuard(ctx, config) {
  const dataDir = config?.dataDir ?? 'learning'
  return exec => {
    const name = exec?.name
    let targets
    if (name === 'write' || name === 'edit') {
      targets = [exec.arguments?.file_path]
    } else if (name === 'apply_patch') {
      targets = patchTargets(exec.arguments?.input)
      if (!targets) return UNRESOLVED_REASON
    } else if (name === 'str_replace_editor') {
      if (exec.arguments?.command === 'view') return undefined
      targets = [exec.arguments?.path]
    } else {
      return undefined
    }
    const paths = sessionPaths(ctx, exec, dataDir)
    for (const target of targets) {
      const state = targetState(target, paths)
      if (state === 'protected') return PROTECTED_REASON(dataDir)
      if (state === 'unresolved') return UNRESOLVED_REASON
    }
    return undefined
  }
}
