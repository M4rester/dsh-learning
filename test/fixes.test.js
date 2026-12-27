import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assertCovered } from '../lib/store.js'

test('пустое объяснение не покрывает узлы', () => {
  const lesson = { recap: 'Ученик освоил базовые принципы SOLID, то есть я.', nodes: [
    { id: 'n1', title: 'SRP', goalVerified: true }, { id: 'n2', title: 'OCP', goalVerified: true }] }
  const same = 'освоил базовые принципы'
  assert.throws(() => assertCovered(lesson, [{ node: 'n1', quote: same }, { node: 'n2', quote: same }]), /n2/)
  assert.throws(() => assertCovered(lesson, [{ node: 'n1', quote: 'одна причина изменения' }]), /n1/)
  lesson.recap = 'У класса одна причина для изменения. Новое добавляем новым кодом, старый не трогаем.'
  assertCovered(lesson, [{ node: 'n1', quote: 'одна причина для изменения' }, { node: 'n2', quote: 'добавляем новым кодом' }])
})

