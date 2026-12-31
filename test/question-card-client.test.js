import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient } from '../test-helpers/client.js'

function choice(id, question) {
  return { id, header: 'Диагностика', question, options: [{ label: 'Правильный' }, { label: 'Неверный' }, { label: 'Не знаю' }] }
}

function questions() {
  return [
    choice('learn:answer:0', 'Первый вопрос'),
    { id: 'learn:confidence:0', header: 'Уверенность', question: 'Насколько вы уверены, %?' },
    choice('learn:answer:1', 'Второй вопрос'),
    { id: 'learn:confidence:1', header: 'Уверенность', question: 'Насколько вы уверены, %?' },
    { id: 'learn:thoughts', header: 'Мысли', question: 'Как вы рассуждали?' },
  ]
}

function openQuestions() {
  return [
    { id: 'learn:answer', header: 'Прогноз', question: 'Сколько получится?' },
    { id: 'learn:confidence', header: 'Уверенность', question: 'Насколько вы уверены, %?' },
  ]
}

function pending(batch = questions()) {
  return {
    key: 'question:session-1:call-1',
    questions: batch,
    answer: async () => {},
    subscribe: () => () => {},
    getSnapshot: () => ({ channel: 'waterfall', closed: false }),
  }
}

test('learning card selector takes only well-formed learn:_ questions and falls back for everything else', async () => {
  const client = await loadClient()
  const own = pending()
  assert.equal(client.selectLearningQuestion({ pendingInteraction: own }), own)
  assert.equal(client.selectLearningQuestion({ pendingInteraction: pending([{
    id: 'plan', header: 'План', question: 'Идём по плану?', options: [{ label: 'Начинаем' }],
  }]) }), null)
  assert.equal(client.selectLearningQuestion({ pendingInteraction: pending([{ id: 'learn:answer', question: 'Без пары' }]) }), null)
  assert.equal(client.selectLearningQuestion({ pendingInteraction: { ...own, answer: 'не функция' } }), null)
  assert.equal(client.selectLearningQuestion({ pendingInteraction: { ...own, getSnapshot: undefined } }), null)
  assert.equal(client.selectLearningQuestion({ pendingInteraction: { ...own, getSnapshot: () => { throw new Error('нет снимка') } } }), null)
  assert.equal(client.selectLearningQuestion({ pendingInteraction: { ...own, getSnapshot: () => null } }), null)
  assert.equal(client.selectLearningQuestion({ pendingInteraction: null }), null)
  assert.equal(client.selectLearningQuestion({}), null)

  const form = client.learningQuestionForm(questions())
  assert.deepEqual(form.items.map(item => [item.answer.id, item.confidence.id]), [
    ['learn:answer:0', 'learn:confidence:0'],
    ['learn:answer:1', 'learn:confidence:1'],
  ])
  assert.deepEqual(form.items.map(item => item.kind), ['choice', 'choice'])
  assert.equal(form.thoughts.id, 'learn:thoughts')
  assert.equal(client.learningQuestionForm([
    choice('learn:answer', 'Один вопрос'),
    { id: 'learn:confidence', header: 'Уверенность', question: 'Насколько?' },
  ]).items[0].answer.id, 'learn:answer')
  assert.equal(client.learningQuestionForm([
    choice('learn:answer', 'Один вопрос'),
  ]), null, 'a question without a confidence pair falls back')
  assert.equal(client.learningQuestionForm([
    choice('learn:answer', 'Один вопрос'),
    { id: 'learn:confidence', header: 'Уверенность', question: 'Насколько?' },
    { id: 'learn:unknown', header: '?', question: '?' },
  ]), null, 'an unknown learning question falls back')
})

test('learning answer batch carries choice or custom, confidence only when set and thoughts and requires every choice', async () => {
  const client = await loadClient()
  const batch = questions()
  const draft = client.initialLearningDraft(batch)
  assert.deepEqual(draft, {
    'learn:answer:0': { selected: null, custom: '' },
    'learn:confidence:0': null,
    'learn:answer:1': { selected: null, custom: '' },
    'learn:confidence:1': null,
    'learn:thoughts': '',
  })
  assert.equal(client.buildLearningAnswer(batch, draft), null)
  draft['learn:answer:0'] = { selected: 'Правильный', custom: '' }
  assert.equal(client.buildLearningAnswer(batch, draft), null, 'the second choice is still unanswered')
  draft['learn:answer:1'] = { selected: 'Неверный', custom: '' }
  assert.deepEqual(client.buildLearningAnswer(batch, draft), {
    answers: [
      { id: 'learn:answer:0', selected: ['Правильный'] },
      { id: 'learn:confidence:0', selected: [] },
      { id: 'learn:answer:1', selected: ['Неверный'] },
      { id: 'learn:confidence:1', selected: [] },
      { id: 'learn:thoughts', selected: [] },
    ],
  }, 'an untouched slider is sent without confidence, not as 50')
  draft['learn:confidence:0'] = 0
  draft['learn:confidence:1'] = 50
  assert.deepEqual(client.buildLearningAnswer(batch, draft), {
    answers: [
      { id: 'learn:answer:0', selected: ['Правильный'] },
      { id: 'learn:confidence:0', selected: [], custom: '0' },
      { id: 'learn:answer:1', selected: ['Неверный'] },
      { id: 'learn:confidence:1', selected: [], custom: '50' },
      { id: 'learn:thoughts', selected: [] },
    ],
  }, 'explicit 0 and explicit 50 are sent as values')
  draft['learn:confidence:0'] = 100
  draft['learn:confidence:1'] = 100
  assert.deepEqual(client.buildLearningAnswer(batch, draft), {
    answers: [
      { id: 'learn:answer:0', selected: ['Правильный'] },
      { id: 'learn:confidence:0', selected: [], custom: '100' },
      { id: 'learn:answer:1', selected: ['Неверный'] },
      { id: 'learn:confidence:1', selected: [], custom: '100' },
      { id: 'learn:thoughts', selected: [] },
    ],
  })

  draft['learn:answer:0'] = { selected: 'Правильный', custom: 'Свободный ответ' }
  draft['learn:thoughts'] = 'Мои мысли'
  draft['learn:confidence:0'] = 150
  draft['learn:confidence:1'] = -5
  assert.deepEqual(client.buildLearningAnswer(batch, draft).answers, [
    { id: 'learn:answer:0', selected: [], custom: 'Свободный ответ' },
    { id: 'learn:confidence:0', selected: [] },
    { id: 'learn:answer:1', selected: ['Неверный'] },
    { id: 'learn:confidence:1', selected: [] },
    { id: 'learn:thoughts', selected: [], custom: 'Мои мысли' },
  ], 'out-of-range confidence is invalid, not clamped')
  draft['learn:answer:1'] = { selected: 'Не знаю', custom: '' }
  assert.deepEqual(client.buildLearningAnswer(batch, draft).answers[2], {
    id: 'learn:answer:1', selected: ['Не знаю'],
  })
  draft['learn:answer:1'] = { selected: 'Такого варианта нет', custom: '' }
  assert.equal(client.buildLearningAnswer(batch, draft), null)
  draft['learn:answer:1'] = { selected: 'Неверный', custom: '' }
  draft['learn:confidence:0'] = 'abc'
  draft['learn:confidence:1'] = ''
  assert.deepEqual(client.buildLearningAnswer(batch, draft).answers, [
    { id: 'learn:answer:0', selected: [], custom: 'Свободный ответ' },
    { id: 'learn:confidence:0', selected: [] },
    { id: 'learn:answer:1', selected: ['Неверный'] },
    { id: 'learn:confidence:1', selected: [] },
    { id: 'learn:thoughts', selected: [], custom: 'Мои мысли' },
  ], 'empty and non-numeric confidence are not values')

  const confidenceAnswer = (input, index = 0) => {
    const probe = client.initialLearningDraft(batch)
    probe['learn:answer:0'] = { selected: 'Правильный', custom: '' }
    probe['learn:answer:1'] = { selected: 'Неверный', custom: '' }
    probe[`learn:confidence:${index}`] = input
    return client.buildLearningAnswer(batch, probe).answers.find(answer => answer.id === `learn:confidence:${index}`)
  }
  for (const value of [150, -5, 0.9, 50.5, '0.9', '7 из 10', 'на 70-80', '-5', '101', '75%%', 'abc', '']) {
    assert.deepEqual(confidenceAnswer(value), { id: 'learn:confidence:0', selected: [] }, `недопустимая уверенность: ${String(value)}`)
  }
  for (const [value, expected] of [[0, '0'], [100, '100'], [75, '75'], ['0', '0'], ['100%', '100'], ['75%', '75'], [' 75 % ', '75']]) {
    assert.equal(confidenceAnswer(value).custom, expected, `допустимая уверенность: ${JSON.stringify(value)}`)
  }
})

test('open learning questions use one big answer field, confidence and Не знаю', async () => {
  const client = await loadClient()
  const batch = openQuestions()
  const form = client.learningQuestionForm(batch)
  assert.equal(form.items.length, 1)
  assert.equal(form.items[0].kind, 'open')
  assert.equal(form.thoughts, null)
  const own = pending(batch)
  assert.equal(client.selectLearningQuestion({ pendingInteraction: own }), own)
  const draft = client.initialLearningDraft(batch)
  assert.deepEqual(draft, { 'learn:answer': '', 'learn:confidence': null })
  assert.equal(client.buildLearningAnswer(batch, draft), null)
  draft['learn:answer'] = 'Не знаю'
  assert.deepEqual(client.buildLearningAnswer(batch, draft), {
    answers: [
      { id: 'learn:answer', selected: [], custom: 'Не знаю' },
      { id: 'learn:confidence', selected: [] },
    ],
  })
  draft['learn:confidence'] = 100
  assert.deepEqual(client.buildLearningAnswer(batch, draft), {
    answers: [
      { id: 'learn:answer', selected: [], custom: 'Не знаю' },
      { id: 'learn:confidence', selected: [], custom: '100' },
    ],
  })
})

function memoryStorage() {
  const data = new Map()
  return {
    getItem(key) { return data.has(key) ? data.get(key) : null },
    setItem(key, value) { data.set(key, String(value)) },
    removeItem(key) { data.delete(key) },
  }
}

test('learning draft rounds-trips by stable key, ignores another composition and is cleared', async () => {
  const client = await loadClient()
  const batch = questions()
  const draft = client.initialLearningDraft(batch)
  draft['learn:answer:0'] = { selected: 'Правильный', custom: '' }
  draft['learn:confidence:0'] = 75
  draft['learn:answer:1'] = { selected: null, custom: 'Свой ответ' }
  draft['learn:confidence:1'] = 30
  draft['learn:thoughts'] = 'Рассуждал так'
  const storage = memoryStorage()
  const untouched = client.initialLearningDraft(batch)
  assert.equal(client.learningDraftHasInput(batch, untouched), false)
  assert.equal(client.saveLearningDraft('question:session-1:call-0', batch, untouched, storage), true)
  assert.deepEqual(client.readLearningDraft('question:session-1:call-0', batch, storage), untouched)
  const half = client.initialLearningDraft(batch)
  half['learn:confidence:0'] = 50
  assert.equal(client.learningDraftHasInput(batch, half), true, 'explicit 50 counts as input')
  const zero = client.initialLearningDraft(batch)
  zero['learn:confidence:0'] = 0
  assert.equal(client.learningDraftHasInput(batch, zero), true, 'explicit 0 counts as input')
  assert.equal(client.saveLearningDraft('question:session-1:call-1', batch, draft, storage), true)
  assert.deepEqual(client.readLearningDraft('question:session-1:call-1', batch, storage), draft)
  assert.equal(client.readLearningDraft('question:session-1:call-2', batch, storage), null)
  const changed = batch.map(q => q.id === 'learn:answer:0' ? { ...q, question: 'Другой вопрос' } : q)
  assert.equal(client.readLearningDraft('question:session-1:call-1', changed, storage), null)
  assert.equal(client.readLearningDraft('question:session-1:call-1', batch, storage), null, 'a mismatched draft is removed')
  assert.equal(client.learningDraftHasInput(batch, client.initialLearningDraft(batch)), false)
  assert.equal(client.learningDraftHasInput(batch, draft), true)
  assert.equal(client.saveLearningDraft('question:session-1:call-1', batch, draft, storage), true)
  client.clearLearningDraft('question:session-1:call-1', storage)
  assert.equal(client.readLearningDraft('question:session-1:call-1', batch, storage), null)

  const open = openQuestions()
  const openDraft = { 'learn:answer': 'Мой прогноз', 'learn:confidence': 65 }
  assert.equal(client.learningDraftHasInput(open, client.initialLearningDraft(open)), false)
  assert.equal(client.saveLearningDraft('question:session-2:call-2', open, openDraft, storage), true)
  assert.deepEqual(client.readLearningDraft('question:session-2:call-2', open, storage), openDraft)
  assert.equal(client.saveLearningDraft('question:session-2:call-3', open, { ...openDraft, 'learn:confidence': 150 }, storage), true)
  assert.equal(client.readLearningDraft('question:session-2:call-3', open, storage)['learn:confidence'], null,
    'an out-of-range saved confidence is discarded instead of clamped')
  assert.equal(client.saveLearningDraft('question:session-2:call-4', open, { ...openDraft, 'learn:confidence': 50 }, storage), true)
  assert.deepEqual(client.readLearningDraft('question:session-2:call-4', open, storage), {
    'learn:answer': 'Мой прогноз', 'learn:confidence': 50,
  }, 'an explicit 50 survives the draft round-trip')
  assert.equal(client.saveLearningDraft('question:session-2:call-5', open, { ...openDraft, 'learn:confidence': 'abc' }, storage), true)
  assert.deepEqual(client.readLearningDraft('question:session-2:call-5', open, storage), {
    'learn:answer': 'Мой прогноз', 'learn:confidence': null,
  }, 'a non-numeric saved confidence is not restored as 50')
  assert.equal(client.saveLearningDraft('question:session-2:call-6', open, openDraft, storage), true)
  const legacy = JSON.parse(storage.getItem('dsh-learning:draft:question:session-2:call-6'))
  legacy.version = 1
  legacy.values['learn:confidence'] = 50
  storage.setItem('dsh-learning:draft:question:session-2:call-6', JSON.stringify(legacy))
  assert.equal(client.readLearningDraft('question:session-2:call-6', open, storage), null,
    'a 0.3.0 draft is discarded instead of treating its default 50 as explicit')
  assert.equal(storage.getItem('dsh-learning:draft:question:session-2:call-6'), null)

  const broken = {
    getItem() { throw new Error('нет доступа') },
    setItem() { throw new Error('нет места') },
    removeItem() { throw new Error('нет доступа') },
  }
  assert.equal(client.readLearningDraft('key', open, broken), null)
  assert.equal(client.saveLearningDraft('key', open, openDraft, broken), false)
  client.clearLearningDraft('key', broken)
})

test('client registers the learning card above the built-in composer presentation', async () => {
  const client = await loadClient()
  const registrations = []
  const previousEventSource = globalThis.EventSource
  globalThis.EventSource = undefined
  try {
    client.apply({
      effect(fn) { return fn() },
      slots: {
        inject(name, fn) { fn() },
        register(spec, component) {
          registrations.push({ spec, component })
          return () => {}
        },
      },
      inject() {},
    })
  } finally {
    if (previousEventSource === undefined) delete globalThis.EventSource
    else globalThis.EventSource = previousEventSource
  }
  const registration = registrations.find(item => item.spec.name === 'conversation.composer')
  assert.ok(registration, 'conversation.composer is registered')
  assert.equal(typeof registration.component, 'function')
  assert.ok(registration.spec.priority < 0, 'entry runs before the built-in priority 0')
  const own = pending()
  assert.equal(registration.spec.select({ pendingInteraction: own }), own)
  assert.equal(registration.spec.select({ pendingInteraction: pending([{
    id: 'plan', header: 'План', question: 'Идём по плану?', options: [{ label: 'Начинаем' }],
  }]) }), null)
})
