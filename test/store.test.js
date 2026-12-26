import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addToGraph, planOrder, readLines } from '../lib/store.js'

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
