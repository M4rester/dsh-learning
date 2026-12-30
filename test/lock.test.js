import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { removeTemp } from '../test-helpers/temp.js'

// Два независимых экземпляра модуля не делят очередь в памяти: это проверяет именно файловую блокировку.
const { locked: lockedA } = await import('../lib/lock.js?instance=a')
const { locked: lockedB } = await import('../lib/lock.js?instance=b')

test('file lock serializes independent module instances and releases after success/error', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-'))
  t.after(() => removeTemp(dir))
  const counter = join(dir, 'counter.txt')
  await writeFile(counter, '0')
  const bump = () => lockedA(dir, async () => {
    const value = Number(await readFile(counter, 'utf8'))
    await new Promise(resolve => setTimeout(resolve, 80))
    await writeFile(counter, String(value + 1))
  }, { waitMs: 3000 })
  await Promise.all([bump(), lockedB(dir, async () => {
    const value = Number(await readFile(counter, 'utf8'))
    await new Promise(resolve => setTimeout(resolve, 80))
    await writeFile(counter, String(value + 1))
  }, { waitMs: 3000 })])
  assert.equal(await readFile(counter, 'utf8'), '2')
  await assert.rejects(lockedA(dir, async () => { throw new Error('boom') }), /boom/)
  assert.equal(await lockedB(dir, async () => 'after-error', { waitMs: 500 }), 'after-error')
  await assert.rejects(stat(join(dir, '.lock')), error => error.code === 'ENOENT')
})

test('stale lock left by a dead process is recovered', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-stale-'))
  t.after(() => removeTemp(dir))
  const lockFile = join(dir, '.lock')
  await writeFile(lockFile, JSON.stringify({ pid: 999999, token: 'stale', createdAt: new Date().toISOString() }))
  const old = new Date(Date.now() - 60_000)
  await utimes(lockFile, old, old)
  assert.equal(await lockedA(dir, async () => 'recovered', { staleMs: 100, waitMs: 1000 }), 'recovered')
  await assert.rejects(stat(lockFile), error => error.code === 'ENOENT')
})

test('stale lock is recovered by owner pid even while its mtime is inside a long TTL', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-pid-'))
  t.after(() => removeTemp(dir))
  const lockFile = join(dir, '.lock')
  await writeFile(lockFile, JSON.stringify({ pid: 999999, token: 'dead', createdAt: new Date().toISOString() }))
  const recentButDead = new Date(Date.now() - 3_000)
  await utimes(lockFile, recentButDead, recentButDead)
  assert.equal(await lockedA(dir, async () => 'pid-recovered', { staleMs: 60_000, waitMs: 1500 }), 'pid-recovered')
})

test('heartbeat keeps a live long operation from being reaped by a second instance', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-heartbeat-'))
  t.after(() => removeTemp(dir))
  const options = { staleMs: 300, waitMs: 3000 }
  let active = 0
  let overlap = false
  const order = []
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const first = lockedA(dir, async () => {
    active++
    order.push('a-start')
    await sleep(600)
    order.push('a-end')
    active--
  }, options)
  await sleep(50)
  const second = lockedB(dir, async () => {
    if (active > 0) overlap = true
    active++
    order.push('b-start')
    await sleep(20)
    order.push('b-end')
    active--
  }, options)
  await Promise.all([first, second])
  assert.equal(overlap, false)
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end'])
})

test('several instances racing to recover one stale lock do not enter the critical section together', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-race-'))
  t.after(() => removeTemp(dir))
  const lockFile = join(dir, '.lock')
  await writeFile(lockFile, JSON.stringify({ pid: 999999, token: 'stale-race', createdAt: new Date().toISOString() }))
  const old = new Date(Date.now() - 60_000)
  await utimes(lockFile, old, old)
  const modules = await Promise.all(Array.from({ length: 6 }, (_, index) => import(`../lib/lock.js?race=${index}`)))
  let active = 0
  let overlap = false
  await Promise.all(modules.map(({ locked }) => locked(dir, async () => {
    active++
    if (active > 1) overlap = true
    await new Promise(resolve => setTimeout(resolve, 25))
    active--
  }, { waitMs: 5000 })))
  assert.equal(overlap, false)
  assert.equal(active, 0)
})

test('two OS processes serialize a shared counter', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lock-process-'))
  t.after(() => removeTemp(dir))
  const counter = join(dir, 'counter.txt')
  await writeFile(counter, '0')
  const worker = fileURLToPath(new URL('../test-helpers/lock-worker.js', import.meta.url))
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, dir, counter], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`lock worker exited ${code}: ${stderr}`)))
  })
  await Promise.all([run(), run(), run()])
  assert.equal(await readFile(counter, 'utf8'), '3')
  await assert.rejects(stat(join(dir, '.lock')), error => error.code === 'ENOENT')
})
