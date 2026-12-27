import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendLine, saveLesson } from '../lib/store.js'
import { dashboardData, dashboardRoute } from '../lib/dashboard.js'
import { removeTemp } from '../test-helpers/temp.js'

test('dashboard reads lessons, links practice and computes due reviews', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-dashboard-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  assert.equal((await dashboardData(cwd)).lesson, null)
  await saveLesson(dir, { schemaVersion: 2, topic: 'Тема', nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: true }] })
  await appendLine(dir, 'propositions.jsonl', { id: 'p1', text: 'Идея' })
  await appendLine(dir, 'propositions.jsonl', { id: 'p2', text: 'Другая идея' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a1', problem: 'Задача' })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a1', targets: ['p1'], solved: true, confidence: 90, hints: 0, at: '2026-01-01T00:00:00Z' })
  const data = await dashboardData(cwd, 'learning', new Date('2026-01-01T01:00:00Z'))
  assert.equal(data.lesson.nodes[0].done, true)
  assert.equal(data.practice[0].problem, 'Задача')
  assert.deepEqual(data.due, ['p2'])
})

test('dashboard route restricts access to listed sessions and GET', async () => {
  const route = dashboardRoute({ sessions: { list: () => [] } }, {})
  const request = async (method, url) => {
    let status, body
    await route.handler({ method, url }, {
      writeHead: s => { status = s },
      end: text => { body = JSON.parse(text) },
    })
    return { status, body }
  }
  assert.deepEqual(await request('GET', route.path), { status: 200, body: { workspaces: [] } })
  assert.equal((await request('GET', route.path + '?session=unknown')).status, 404)
  assert.equal((await request('POST', route.path)).status, 405)
})
