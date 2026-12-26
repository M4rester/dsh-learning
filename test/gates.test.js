import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyCheck, assertAllDone, assertCanCheck, graphSvg, mergeProgress, reopenGoal, wrap } from '../lib/store.js'

const node = () => ({ id: 'n1', title: 'Общий ток равен сумме токов', needs: [], done: false, predicted: true })

test('после ошибки нужны новое объяснение и два верных ответа, один на цель', () => {
  const n = node()
  applyCheck(n, { question: 'q1' }, false)
  assert.throws(() => assertCanCheck(n, { question: 'q2' }), /reexplanation/)
  applyCheck(n, { question: 'q2', reexplanation: 'x'.repeat(90) }, true)
  assert.equal(n.done, false)
  applyCheck(n, { question: 'q3' }, true)
  assert.equal(n.done, false, 'два подшага без проверки цели не закрывают узел')
  applyCheck(n, { question: 'q4', goal_check: true }, true)
  assert.equal(n.done, true)
  assert.throws(() => assertCanCheck(n, { question: 'q1' }), /уже был/)
})

test('перестройка плана сохраняет прогресс и долг', () => {
  const done = { ...node(), done: true }
  assert.equal(mergeProgress([done], [{ ...done, id: 'x', known: false }])[0].done, true)
  const debt = { ...node(), debt: 2 }
  assert.equal(mergeProgress([debt], [{ ...debt, known: true }])[0].done, false)
  assert.throws(() => mergeProgress([debt], [{ id: 'z', title: 'Другое', needs: [] }]), /Нельзя убрать/)
})

test('без пройденных узлов сохранить нельзя; непринятое объяснение открывает цель', () => {
  const lesson = { approved: true, nodes: [{ ...node(), done: true }], recap: 'текст' }
  assertAllDone(lesson)
  reopenGoal(lesson)
  assert.throws(() => assertAllDone(lesson), /n1/)
})

test('схема графа не обрезает подписи', () => {
  const long = 'При параллельном соединении все резисторы подключены к тем же двум узлам, поэтому напряжение одинаково'
  assert.equal(wrap(long).join(' '), long)
  const svg = graphSvg([{ id: 'p1', text: long }, { id: 'p2', text: 'R < r & всё' }], [{ premises: ['p1'], conclusion: 'p2' }])
  assert.match(svg, /одинаково/)
  assert.match(svg, /&lt; r &amp;/)
})
