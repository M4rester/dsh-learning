import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadLesson, readLines, saveLesson } from '../lib/store.js'
import { loadTools } from '../test-helpers/tools.js'

const { apply } = await loadTools()

function harness(cwd, answer, callId = 'call-1') {
  const tools = new Map()
  const asked = []
  const requests = []
  apply({
    tools: { register: tool => tools.set(tool.name, tool) },
    userQuestions: {
      ask: async request => {
        requests.push(request)
        asked.push(request.questions)
        return { answers: answer(request.questions) }
      },
    },
  })
  const exec = { callId, agent: { session: { header: { cwd } } } }
  return {
    asked, requests,
    async call(name, args = {}) {
      return JSON.parse(await tools.get(name).execute(args, exec))
    },
  }
}

test('learn_probe composes learning questions without correct/explanation and receives confidence and thoughts', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-questions-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const h = harness(cwd, questions => questions.map(q => {
    if (q.id === 'learn:answer:0') return { id: q.id, selected: ['Числитель'] }
    if (q.id === 'learn:answer:1') return { id: q.id, selected: ['Сколько частей взято'] }
    if (q.id === 'learn:confidence:0') return { id: q.id, selected: [], custom: '75' }
    if (q.id === 'learn:confidence:1') return { id: q.id, selected: [], custom: '25' }
    if (q.id === 'learn:thoughts') return { id: q.id, selected: [], custom: 'Перепутал части' }
    throw new Error('Неожиданный вопрос: ' + q.id)
  }))
  await h.call('learn_start', { topic: 'Дроби', goal: 'Понимать доли' })
  const result = await h.call('learn_probe', {
    questions: [
      { skill: 'Знаменатель', question: 'Что такое знаменатель?', correct: 'Число частей',
        wrong: ['Числитель', 'Сумма'], explanation: 'Пояснение про части' },
      { skill: 'Числитель', question: 'Что такое числитель?', correct: 'Сколько частей взято',
        wrong: ['Число частей', 'Сумма'], explanation: 'Пояснение про взятые части' },
    ],
  })
  const questions = h.asked[0]
  assert.deepEqual(questions.map(q => q.id), [
    'learn:answer:0', 'learn:confidence:0', 'learn:answer:1', 'learn:confidence:1', 'learn:thoughts',
  ])
  for (const q of questions) {
    for (const hidden of ['correct', 'wrong', 'explanation']) assert.equal(hidden in q, false, hidden)
    if (q.options) {
      for (const option of q.options) assert.deepEqual(Object.keys(option), ['label'])
      assert.ok(q.options.some(option => option.label === 'Не знаю'))
    }
  }
  assert.equal(questions[1].options, undefined, 'confidence is a slider question')
  assert.equal(questions[4].options, undefined, 'thoughts is an open question')
  assert.doesNotMatch(JSON.stringify(questions), /Пояснение про/)

  const parsed = JSON.parse(result.text)
  assert.deepEqual(parsed.results.map(item => [item.skill, item.result, item.confidence]), [
    ['Знаменатель', 'НЕВЕРНО, выбрано: Числитель', 75],
    ['Числитель', 'верно', 25],
  ])
  assert.match(parsed.results[0].note, /уверенная ошибка/)
  assert.match(parsed.results[1].note, /верно, но неуверенно/)
  assert.deepEqual(parsed.results.map(item => item.answer), ['Числитель', 'Сколько частей взято'])
  assert.equal(parsed.thinking, 'Перепутал части')
  assert.equal(result.view.items[0].answer, 'Числитель')
  assert.equal(result.view.items[0].confidence, 75)
  assert.equal(result.view.items[1].answer, 'Сколько частей взято')
  const probes = (await loadLesson(join(cwd, 'learning'))).probes
  assert.deepEqual(probes.map(probe => Object.keys(probe).sort()), [
    ['confidence', 'note', 'result', 'skill'],
    ['confidence', 'note', 'result', 'skill'],
  ], 'the stored probe format is unchanged')
})

test('learn_check asks learning questions, sends confidence and thoughts, and keeps the free-answer branch', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-check-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, id: 'lesson-1', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], done: false, predicted: true, debt: 0 }],
  })
  let replies
  const h = harness(cwd, questions => replies(questions))
  const check = {
    node: 'n1', question: 'Что сначала?', correct: 'Привести к общему знаменателю',
    wrong: ['Сложить знаменатели', 'Перемножить числители'], explanation: 'Нужны одинаковые части.', goal_check: false,
  }

  replies = questions => questions.map(q => {
    if (q.id === 'learn:answer') return { id: q.id, selected: ['Сложить знаменатели'] }
    if (q.id === 'learn:confidence') return { id: q.id, selected: [], custom: '90' }
    if (q.id === 'learn:thoughts') return { id: q.id, selected: [], custom: 'Так быстрее' }
    throw new Error('Неожиданный вопрос: ' + q.id)
  })
  const wrong = await h.call('learn_check', check)
  assert.deepEqual(h.asked[0].map(q => q.id), ['learn:answer', 'learn:confidence', 'learn:thoughts'])
  for (const q of h.asked[0]) {
    for (const hidden of ['correct', 'wrong', 'explanation']) assert.equal(hidden in q, false, hidden)
  }
  assert.equal(h.asked[0][1].options, undefined)
  assert.doesNotMatch(JSON.stringify(h.asked[0]), /Нужны одинаковые части/)
  const parsed = JSON.parse(wrong.text)
  assert.equal(parsed.result, 'НЕВЕРНО, выбрано: Сложить знаменатели')
  assert.equal(parsed.answer, 'Сложить знаменатели')
  assert.equal(parsed.confidence, 90)
  assert.equal(parsed.thinking, 'Так быстрее')

  replies = questions => questions.map(q => {
    if (q.id === 'learn:answer') return { id: q.id, selected: [], custom: 'Нужно одинаковое число частей' }
    if (q.id === 'learn:confidence') return { id: q.id, selected: [], custom: '60' }
    if (q.id === 'learn:thoughts') return { id: q.id, selected: [], custom: 'Пицца по долям' }
    throw new Error('Неожиданный вопрос: ' + q.id)
  })
  const again = 'Представьте две пиццы разного размера, разрезанные на разные доли. Сначала выразим обе доли в одинаковых кусочках.'
  const free = await h.call('learn_check', { ...check, question: 'Как подготовить половину и треть?', reexplanation: again })
  assert.match(free.text, /Свободный ответ: Нужно одинаковое число частей/)
  assert.match(free.text, /learn_assess/)
  assert.match(free.text, /Уверенность, %: 60/)
  assert.match(free.text, /Мысли: Пицца по долям/)
  assert.equal(free.view.thinking, 'Пицца по долям')
  assert.equal(free.view.status, 'Ожидает оценки')
  const lesson = await loadLesson(dir)
  assert.equal(lesson.nodes[0].pending.answer, 'Нужно одинаковое число частей')
  assert.equal(lesson.nodes[0].pending.confidence, 60)
  assert.equal(lesson.nodes[0].done, false)
  const assessed = await h.call('learn_assess', { node: 'n1', correct: true, feedback: 'Смысл верен.' })
  assert.equal(JSON.parse(assessed.text).confidence, 60)
})

test('open learning questions ask for answer and confidence with wait callId and reach the model', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-open-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, id: 'lesson-open', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], done: false, predicted: false, debt: 0 }],
  })
  const h = harness(cwd, questions => questions.map(q => q.id === 'learn:answer'
    ? { id: q.id, selected: [], custom: 'Примерно половина' }
    : { id: q.id, selected: [], custom: '65' }), 'call-predict')
  const predict = await h.call('learn_predict', { node: 'n1', question: 'Сколько получится?' })
  assert.deepEqual(h.asked[0].map(q => q.id), ['learn:answer', 'learn:confidence'])
  assert.equal(h.asked[0][0].options, undefined)
  assert.equal(h.asked[0][1].options, undefined)
  assert.deepEqual(h.requests[0].wait, { callId: 'call-predict' })
  assert.match(predict.text, /Прогноз ученика: Примерно половина/)
  assert.match(predict.text, /Уверенность, %: 65/)
  assert.equal(predict.view.items[0].confidence, 65)
  assert.equal((await loadLesson(dir)).nodes[0].predicted, true)

  const recapCwd = await mkdtemp(join(tmpdir(), 'dsh-recap-'))
  t.after(() => rm(recapCwd, { recursive: true, force: true }))
  const recapDir = join(recapCwd, 'learning')
  await saveLesson(recapDir, {
    schemaVersion: 2, id: 'lesson-recap', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], done: true, predicted: true, debt: 0 }],
  })
  const recapAnswer = 'Чтобы сложить дроби, привожу их к общему знаменателю и складываю числители.'
  const r = harness(recapCwd, questions => questions.map(q => q.id === 'learn:answer'
    ? { id: q.id, selected: [], custom: recapAnswer }
    : { id: q.id, selected: [], custom: '80' }), 'call-recap')
  const recap = await r.call('learn_recap')
  assert.deepEqual(r.asked[0].map(q => q.id), ['learn:answer', 'learn:confidence'])
  assert.equal(r.asked[0][0].options, undefined)
  assert.deepEqual(r.asked[0][1].options.map(option => option.label), ['0%', '25%', '50%', '75%', '100%'])
  assert.deepEqual(r.requests[0].wait, { callId: 'call-recap' })
  assert.match(recap.text, new RegExp(recapAnswer.slice(0, 20)))
  assert.match(recap.text, /Уверенность: 80/)
  assert.equal(recap.view.items[0].confidence, 80)
  assert.equal((await loadLesson(recapDir)).recap, recapAnswer)

  const p = harness(recapCwd, questions => questions.map(q => q.id === 'learn:answer'
    ? { id: q.id, selected: [], custom: '1/2' }
    : { id: q.id, selected: [], custom: '70' }), 'call-problem')
  const problem = await p.call('learn_problem', { problem: 'Сложите 1/3 и 1/6' })
  assert.deepEqual(p.asked[0].map(q => q.id), ['learn:answer', 'learn:confidence'])
  assert.equal(p.asked[0][0].options, undefined)
  assert.deepEqual(p.asked[0][1].options.map(option => option.label), ['0%', '25%', '50%', '75%', '100%'])
  assert.deepEqual(p.requests[0].wait, { callId: 'call-problem' })
  assert.match(problem.text, /Решение и мысли ученика: 1\/2/)
  assert.match(problem.text, /Уверенность, %: 70/)
  assert.deepEqual(problem.view.items[0], {
    question: 'Сложите 1/3 и 1/6', answer: '1/2', confidence: 70,
  })
  const attempts = await readLines(recapDir, 'attempts.jsonl')
  assert.equal(attempts[0].answered, true)
  assert.equal(attempts[0].confidence, 70)
})
