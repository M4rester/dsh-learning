import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadLesson, readLines, saveLesson } from '../lib/store.js'
import { loadTools } from '../test-helpers/tools.js'
import { removeTemp } from '../test-helpers/temp.js'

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
  t.after(() => removeTemp(cwd))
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
  t.after(() => removeTemp(cwd))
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
  t.after(() => removeTemp(cwd))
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
  t.after(() => removeTemp(recapCwd))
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

test('learn_probe keeps an untouched confidence null without calibration notes', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-probe-null-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  const items = [
    { skill: 'Знаменатель', question: 'Что такое знаменатель?', correct: 'Число частей',
      wrong: ['Числитель', 'Сумма'], explanation: 'Пояснение про части' },
    { skill: 'Числитель', question: 'Что такое числитель?', correct: 'Сколько частей взято',
      wrong: ['Число частей', 'Сумма'], explanation: 'Пояснение про взятые части' },
  ]
  let mode = 'missing'
  const h = harness(cwd, questions => {
    const answers = questions.filter(q => q.id.startsWith('learn:answer:')).map(q => ({
      id: q.id,
      selected: [q.id === 'learn:answer:0' ? 'Число частей' : 'Сумма'],
    }))
    if (mode === 'empty') {
      for (const q of questions) {
        if (q.id.startsWith('learn:confidence:')) answers.push({ id: q.id, selected: [] })
      }
    }
    if (mode === 'bare') {
      for (const q of questions) {
        if (q.id.startsWith('learn:confidence:')) answers.push({ id: q.id })
      }
    }
    return answers
  })
  await h.call('learn_start', { topic: 'Дроби', goal: 'Понимать доли' })
  const missing = await h.call('learn_probe', { questions: items })
  mode = 'empty'
  const empty = await h.call('learn_probe', { questions: items })
  mode = 'bare'
  const bare = await h.call('learn_probe', { questions: items })
  for (const result of [missing, empty, bare]) {
    const parsed = JSON.parse(result.text)
    assert.deepEqual(parsed.results.map(item => [item.result, item.confidence]), [
      ['верно', null],
      ['НЕВЕРНО, выбрано: Сумма', null],
    ])
    for (const item of parsed.results) {
      assert.equal('note' in item, false, 'no calibration note without explicit confidence')
    }
    assert.doesNotMatch(result.text, /догадк|уверенная ошибка/)
    assert.deepEqual(result.view.items.map(item => item.confidence), [null, null])
  }
  const probes = (await loadLesson(dir)).probes
  assert.equal(probes.length, 6)
  for (const probe of probes) {
    assert.equal(probe.confidence, null)
    assert.equal('note' in probe, false)
  }
})

test('learn_problem reads confidence from the selected option when the custom field is empty', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-problem-selected-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, id: 'lesson-problem-selected', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], done: false, predicted: true, debt: 0 }],
  })
  const h = harness(cwd, questions => questions.map(q => {
    if (q.id === 'learn:answer') return { id: q.id, selected: [], custom: 'Складываю числители' }
    if (q.id === 'learn:confidence') return { id: q.id, selected: ['75%'], custom: '' }
    throw new Error('Неожиданный вопрос: ' + q.id)
  }))
  const result = await h.call('learn_problem', { problem: 'Сложите 1/3 и 1/6' })
  assert.equal(result.view.items[0].confidence, 75)
  assert.match(result.text, /Уверенность, %: 75/)
  const attempts = await readLines(dir, 'attempts.jsonl')
  assert.equal(attempts.at(-1).confidence, 75)
})

test('learn_check with an untouched confidence keeps verdicts and never adds a guess note', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-check-null-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, id: 'lesson-check-null', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], done: false, predicted: true, debt: 0 }],
  })
  let chooseCorrect = false
  const h = harness(cwd, questions => questions.map(q => {
    if (q.id === 'learn:answer') {
      return { id: q.id, selected: [chooseCorrect ? 'Привести к общему знаменателю' : 'Сложить знаменатели'] }
    }
    if (q.id === 'learn:confidence') return { id: q.id, selected: [] }
    if (q.id === 'learn:thoughts') return { id: q.id, selected: [] }
    throw new Error('Неожиданный вопрос: ' + q.id)
  }))
  const check = {
    node: 'n1', question: 'Что сначала?', correct: 'Привести к общему знаменателю',
    wrong: ['Сложить знаменатели', 'Перемножить числители'], explanation: 'Нужны одинаковые части.', goal_check: false,
  }
  const wrong = await h.call('learn_check', check)
  const parsedWrong = JSON.parse(wrong.text)
  assert.equal(parsedWrong.result, 'НЕВЕРНО, выбрано: Сложить знаменатели')
  assert.equal(parsedWrong.confidence, null)
  assert.equal('note' in parsedWrong, false)
  assert.doesNotMatch(wrong.text, /уверенная ошибка|догадк/)
  assert.equal(wrong.view.items[0].confidence, null)

  chooseCorrect = true
  const reexplanation = 'Представьте две пиццы разного размера, разрезанные на разные доли. Сначала выразим обе доли в одинаковых кусочках.'
  const right = await h.call('learn_check', { ...check, question: 'Что сделать перед сложением?', reexplanation })
  const parsedRight = JSON.parse(right.text)
  assert.equal(parsedRight.result, 'верно')
  assert.equal(parsedRight.confidence, null)
  assert.equal('note' in parsedRight, false)
  assert.doesNotMatch(right.text, /догадк/)
  assert.equal(right.view.items[0].confidence, null)
})

test('learn_check treats a skipped answer as no error and changes no progress', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-check-skip-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, id: 'lesson-check-skip', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{
      id: 'n1', title: 'Общий знаменатель', needs: [], done: false, predicted: true, debt: 2,
      needGoal: true, needsReexplain: false, asked: [], pending: null,
    }],
  })
  let mode = 'missing'
  const h = harness(cwd, questions => {
    if (mode === 'missing') {
      return questions.filter(q => q.id !== 'learn:answer').map(q => ({ id: q.id, selected: [] }))
    }
    if (mode === 'empty') return questions.map(q => ({ id: q.id, selected: [] }))
    return questions.map(q => {
      if (q.id === 'learn:answer') return { id: q.id, selected: ['Привести к общему знаменателю'] }
      if (q.id === 'learn:confidence') return { id: q.id, selected: [], custom: '80' }
      if (q.id === 'learn:thoughts') return { id: q.id, selected: [], custom: 'Так надо' }
      throw new Error('Неожиданный вопрос: ' + q.id)
    })
  })
  const check = {
    node: 'n1', question: 'Что сначала?', correct: 'Привести к общему знаменателю',
    wrong: ['Сложить знаменатели', 'Перемножить числители'], explanation: 'Нужны одинаковые части.', goal_check: false,
  }
  const before = await loadLesson(dir)

  const missing = await h.call('learn_check', check)
  const parsedMissing = JSON.parse(missing.text)
  assert.equal(parsedMissing.skipped, true)
  assert.equal(parsedMissing.result, 'пропущено')
  assert.match(parsedMissing.next, /новый вопрос/)
  assert.equal(missing.view.status, 'Вопрос пропущен')
  assert.deepEqual((await loadLesson(dir)).nodes[0], before.nodes[0], 'a missing answer changes no node state')

  mode = 'empty'
  const empty = await h.call('learn_check', check)
  assert.equal(JSON.parse(empty.text).skipped, true)
  assert.deepEqual((await loadLesson(dir)).nodes[0], before.nodes[0], 'an empty selection changes no node state')

  mode = 'answer'
  const right = await h.call('learn_check', check)
  const parsedRight = JSON.parse(right.text)
  assert.equal(parsedRight.result, 'верно')
  const after = await loadLesson(dir)
  assert.equal(after.nodes[0].done, false)
  assert.equal(after.nodes[0].debt, 1, 'normal progress works after skipped attempts')
  assert.equal(after.nodes[0].asked.length, 1)
})

test('learn_check custom answer with untouched confidence stores null through learn_assess', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-check-free-null-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, id: 'lesson-check-free-null', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], done: false, predicted: true, debt: 0 }],
  })
  const h = harness(cwd, questions => questions.map(q => {
    if (q.id === 'learn:answer') return { id: q.id, selected: [], custom: 'Нужно привести дроби к общему знаменателю' }
    if (q.id === 'learn:confidence') return { id: q.id, selected: [] }
    if (q.id === 'learn:thoughts') return { id: q.id, selected: [], custom: 'Рассуждаю так' }
    throw new Error('Неожиданный вопрос: ' + q.id)
  }))
  const check = {
    node: 'n1', question: 'Что сделать с дробями?', correct: 'Привести к общему знаменателю',
    wrong: ['Сложить знаменатели', 'Перемножить числители'], explanation: 'Нужны одинаковые части.', goal_check: false,
  }
  const pending = await h.call('learn_check', check)
  assert.match(pending.text, /Свободный ответ: Нужно привести дроби к общему знаменателю/)
  assert.match(pending.text, /Уверенность, %: null/)
  assert.equal(pending.view.items[0].confidence, null)
  assert.equal(pending.view.status, 'Ожидает оценки')
  let lesson = await loadLesson(dir)
  assert.equal(lesson.nodes[0].pending.confidence, null)
  const assessed = await h.call('learn_assess', { node: 'n1', correct: true, feedback: 'Смысл верен.' })
  assert.equal(JSON.parse(assessed.text).confidence, null)
  lesson = await loadLesson(dir)
  assert.equal(lesson.nodes[0].pending, null)
})

test('predict, recap and problem accept an untouched confidence as null', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-open-null-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, id: 'lesson-open-null', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], done: false, predicted: true, debt: 0 }],
  })
  const longAnswer = 'Сначала привожу дроби к общему знаменателю, затем складываю числители.'
  const h = harness(cwd, questions => questions.map(q => {
    if (q.id === 'learn:answer') return { id: q.id, selected: [], custom: longAnswer }
    if (q.id === 'learn:confidence') return { id: q.id, selected: [] }
    throw new Error('Неожиданный вопрос: ' + q.id)
  }))
  const predict = await h.call('learn_predict', { node: 'n1', question: 'Сколько получится?' })
  assert.equal(predict.view.items[0].confidence, null)
  assert.match(predict.text, new RegExp(`Прогноз ученика: ${longAnswer.slice(0, 20)}`))
  const lesson = await loadLesson(dir)
  lesson.nodes[0].done = true
  await saveLesson(dir, lesson)
  const recap = await h.call('learn_recap')
  assert.equal(recap.view.items[0].confidence, null)
  assert.match(recap.text, /Объяснение ученика: Сначала привожу дроби/)
  assert.equal((await loadLesson(dir)).recap, longAnswer)
  const problem = await h.call('learn_problem', { problem: 'Сложите 1/3 и 1/6' })
  assert.equal(problem.view.items[0].confidence, null)
  assert.match(problem.text, /Уверенность, %: null/)
  const attempts = await readLines(dir, 'attempts.jsonl')
  assert.equal(attempts.at(-1).confidence, null)
})

test('learn_graph and learn_grade survive malformed practice rows', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-practice-malformed-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, id: 'lesson-malformed', topic: 'Дроби', goal: 'Складывать дроби', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], done: true, predicted: true, debt: 0 }],
  })
  await writeFile(join(dir, 'propositions.jsonl'), `${JSON.stringify({ id: 'p1', text: 'Общий знаменатель' })}\n`)
  await writeFile(join(dir, 'practice.jsonl'), [
    'null',
    JSON.stringify({ at: 'bad', targets: ['p1'], solved: true }),
    JSON.stringify({ at: '2026-01-01T00:00:00Z', targets: ['p1'], solved: true, hints: 0, confidence: null, lesson: 'lesson-malformed' }),
    '',
  ].join('\n'))
  await writeFile(join(dir, 'attempts.jsonl'), `${JSON.stringify({
    attempt: 'a-existing', problem: 'Сложите дроби', hint: false, answered: true, confidence: null,
    at: '2026-01-01T00:00:00Z', lesson: 'lesson-malformed',
  })}\n`)
  const h = harness(cwd, questions => questions.map(q => {
    if (q.id === 'learn:answer') return { id: q.id, selected: [], custom: 'Привести к общему знаменателю' }
    if (q.id === 'learn:confidence') return { id: q.id, selected: [], custom: '70' }
    throw new Error('Неожиданный вопрос: ' + q.id)
  }))

  const graph = await h.call('learn_graph')
  const parsedGraph = JSON.parse(graph.text)
  assert.equal(parsedGraph.total, 1)
  assert.equal(parsedGraph.propositions[0].review.last, '2026-01-01T00:00:00Z')

  const grade = await h.call('learn_grade', {
    attempt: 'a-existing', targets: ['p1'], cue: 'Общий знаменатель', solved: true,
  })
  const parsedGrade = JSON.parse(grade.text)
  assert.equal(parsedGrade.saved, true)
  assert.equal(parsedGrade.review.p1.streak, 2)
})

test('learn_problem accepts only integer confidence from 0 to 100 with an optional percent sign', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-confidence-strict-'))
  t.after(() => removeTemp(cwd))
  let input = '75%'
  const h = harness(cwd, questions => questions.map(q => {
    if (q.id === 'learn:answer') return { id: q.id, selected: [], custom: 'Решение' }
    if (q.id === 'learn:confidence') return { id: q.id, selected: [], custom: input }
    throw new Error('Неожиданный вопрос: ' + q.id)
  }))
  const cases = [
    ['0', 0], ['100', 100], ['75', 75], ['75%', 75], [' 50 % ', 50],
    ['0.9', null], ['7 из 10', null], ['на 70-80', null], ['-5', null], ['101', null], ['abc', null], ['', null],
  ]
  for (const [raw, expected] of cases) {
    input = raw
    const result = await h.call('learn_problem', { problem: 'Задача' })
    assert.equal(result.view.items[0].confidence, expected, `уверенность ${JSON.stringify(raw)}`)
  }
  assert.deepEqual((await readLines(join(cwd, 'learning'), 'attempts.jsonl')).map(row => row.confidence),
    cases.map(([, expected]) => expected))
})
