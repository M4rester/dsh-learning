import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addToGraph, appendLine, planOrder, readLines, reviewSchedule } from '../lib/store.js'
import { removeTemp } from '../test-helpers/temp.js'

test('план: порядок по зависимостям, циклы и неизвестные ссылки отклоняются', () => {
  assert.deepEqual(planOrder([{ id: 'b', needs: ['a'] }, { id: 'a', needs: [] }]), ['a', 'b'])
  assert.throws(() => planOrder([{ id: 'a', needs: ['b'] }, { id: 'b', needs: ['a'] }]), /Цикл/)
  assert.throws(() => planOrder([{ id: 'a', needs: ['x'] }]), /несуществующий/)
})

test('граф: без дублей и без частичной записи при ошибке', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'learn-'))
  const props = [{ id: 'a', text: 'Ток равен напряжению на сопротивление' }]
  await addToGraph(dir, props, [])
  const again = await addToGraph(dir, props, [])
  assert.equal(again.new_propositions, 0)
  await assert.rejects(addToGraph(dir, [{ id: 'b', text: 'Новое' }], [{ premises: ['zz'], conclusion: 'b' }]))
  assert.equal((await readLines(dir, 'propositions.jsonl')).length, 1)
  assert.match(await readFile(join(dir, 'graph.md'), 'utf8'), /graph\.svg/)
})

test('appendLine separates a new JSONL record from a torn last line', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-append-line-'))
  t.after(() => removeTemp(dir))
  const file = join(dir, 'practice.jsonl')
  await appendFile(file, '{"attempt":"broken"', 'utf8')

  await appendLine(dir, 'practice.jsonl', { attempt: 'a1' })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a2' })

  assert.equal(
    await readFile(file, 'utf8'),
    '{"attempt":"broken"\n{"attempt":"a1"}\n{"attempt":"a2"}\n',
    'a torn line stays broken, but new records start on their own lines',
  )
  assert.deepEqual(await readLines(dir, 'practice.jsonl'), [{ attempt: 'a1' }, { attempt: 'a2' }])
})

test('appendLine creates the first JSONL record without a leading blank line', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-append-line-empty-'))
  t.after(() => removeTemp(dir))
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a1' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a2' })
  assert.equal(await readFile(join(dir, 'attempts.jsonl'), 'utf8'), '{"attempt":"a1"}\n{"attempt":"a2"}\n')
  assert.deepEqual(await readLines(dir, 'attempts.jsonl'), [{ attempt: 'a1' }, { attempt: 'a2' }])
})

test('reviewSchedule skips non-objects and practice rows with an invalid at', () => {
  const practice = [
    null, 42, 'text', [],
    { at: 'not-a-date', targets: ['p1'], solved: true },
    { at: null, targets: ['p1'], solved: true },
    { at: '2026-01-01T00:00:00Z', targets: ['p1'], solved: true, hints: 0, confidence: null },
    { at: '2026-01-02T00:00:00Z', targets: 'p1', solved: true },
    { at: '2026-01-02T00:00:00Z', targets: [17, null], solved: true },
  ]
  const schedule = reviewSchedule(practice)
  assert.deepEqual(Object.keys(schedule), ['p1'])
  assert.equal(schedule.p1.streak, 1)
  assert.equal(schedule.p1.last, '2026-01-01T00:00:00Z')
  assert.equal(schedule.p1.due, '2026-01-02T00:00:00.000Z')
})
