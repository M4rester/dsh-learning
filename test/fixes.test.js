import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { assertCovered } from '../lib/store.js'
import { createEngine } from '../lib/voice.js'

test('пустое объяснение не покрывает узлы', () => {
  const lesson = { recap: 'Ученик освоил базовые принципы SOLID, то есть я.', nodes: [
    { id: 'n1', title: 'SRP', goalVerified: true }, { id: 'n2', title: 'OCP', goalVerified: true }] }
  const same = 'освоил базовые принципы'
  assert.throws(() => assertCovered(lesson, [{ node: 'n1', quote: same }, { node: 'n2', quote: same }]), /n2/)
  assert.throws(() => assertCovered(lesson, [{ node: 'n1', quote: 'одна причина изменения' }]), /n1/)
  lesson.recap = 'У класса одна причина для изменения. Новое добавляем новым кодом, старый не трогаем.'
  assertCovered(lesson, [{ node: 'n1', quote: 'одна причина для изменения' }, { node: 'n2', quote: 'добавляем новым кодом' }])
})

test('процесс распознавания: запуск, запрос, остановка', async () => {
  const engine = createEngine({ worker: fileURLToPath(new URL('../fixtures/fake-worker.mjs', import.meta.url)), dataDir: (await import("node:os")).tmpdir() })
  await assert.rejects(engine.transcribe(Buffer.from('x'), 'ru'), /не загружена/)
  await engine.start()
  for (let i = 0; i < 100 && engine.status().state !== 'ready'; i++) await new Promise(r => setTimeout(r, 20))
  assert.equal(await engine.transcribe(Buffer.from('abc'), 'ru'), 'ru:3')
  engine.stop()
  assert.equal(engine.status().state, 'stopped')
})
