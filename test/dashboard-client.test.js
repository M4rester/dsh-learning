import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient } from '../test-helpers/client.js'

const DEFAULTS = { cwd: '', lessons: {}, tab: 'learning', period: '30' }

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null },
    setItem(key, value) { map.set(key, String(value)) },
  }
}

test('dashboard constants and period labels cover 7/30/90/all with defaults', async () => {
  const client = await loadClient()
  assert.equal(client.DASHBOARD_TABS.length, 6)
  assert.deepEqual(client.DASHBOARD_TABS.map(tab => tab.id),
    ['learning', 'review', 'graph', 'progress', 'errors', 'history'])
  assert.deepEqual(client.DASHBOARD_TABS.map(tab => tab.label),
    ['Обучение', 'Повторение', 'Граф знаний', 'Прогресс', 'Ошибки', 'История'])
  assert.deepEqual(client.DASHBOARD_PERIODS.map(period => period.value), ['7', '30', '90', 'all'])
  assert.equal(client.normalizeDashboardTab('history'), 'history')
  assert.equal(client.normalizeDashboardTab('nope'), 'learning')
  assert.equal(client.normalizeDashboardTab(undefined), 'learning')
  assert.equal(client.normalizeDashboardPeriod('7'), '7')
  assert.equal(client.normalizeDashboardPeriod(90), '90')
  assert.equal(client.normalizeDashboardPeriod('all'), 'all')
  assert.equal(client.normalizeDashboardPeriod('365'), '30')
  assert.equal(client.normalizeDashboardPeriod(null), '30')
  assert.equal(client.normalizeDashboardPeriod(''), '30')
  assert.equal(client.dashboardPeriodLabel('30'), '30 дней')
  assert.equal(client.dashboardPeriodLabel('all'), 'Всё время')
  assert.equal(client.dashboardScopeLabel('7'), 'за 7 дней')
  assert.equal(client.dashboardScopeLabel('30'), 'за 30 дней')
  assert.equal(client.dashboardScopeLabel('90'), 'за 90 дней')
  assert.equal(client.dashboardScopeLabel('all'), 'за всё время')
})

test('workspace and lesson fallback picks saved, then active, then first', async () => {
  const client = await loadClient()
  const workspaces = [
    { cwd: 'E:/Work/Alpha', label: 'Alpha' },
    { cwd: 'E:/Work/Beta', label: 'Beta' },
  ]
  assert.equal(client.resolveDashboardWorkspace(workspaces, 'e:\\work\\alpha\\').cwd, 'E:/Work/Alpha')
  assert.equal(client.resolveDashboardWorkspace(workspaces, 'E:/Work/Beta/').cwd, 'E:/Work/Beta')
  assert.equal(client.resolveDashboardWorkspace(workspaces, 'E:/Work/Unknown').cwd, 'E:/Work/Alpha')
  assert.equal(client.resolveDashboardWorkspace(workspaces, '').cwd, 'E:/Work/Alpha')
  assert.equal(client.resolveDashboardWorkspace([], 'E:/Work/Alpha'), null)
  assert.equal(client.resolveDashboardWorkspace(null, null), null)

  const lessons = [
    { id: 'a', topic: 'Тема A' },
    { id: 'b', topic: 'Тема B' },
  ]
  assert.equal(client.resolveDashboardLesson(lessons, 'b', 'a').id, 'b', 'сохранённый урок важнее активного')
  assert.equal(client.resolveDashboardLesson(lessons, 'gone', 'b').id, 'b', 'несуществующий сохранённый откатывается к активному')
  assert.equal(client.resolveDashboardLesson(lessons, null, 'a').id, 'a')
  assert.equal(client.resolveDashboardLesson(lessons, null, 'gone').id, 'a', 'без активного — первый')
  assert.equal(client.resolveDashboardLesson(lessons, '', null).id, 'a')
  assert.equal(client.resolveDashboardLesson([], 'a', 'a'), null)
  assert.equal(client.resolveDashboardLesson(null, 'a', 'a'), null)
})

test('dashboard prefs are namespaced, validated and survive broken storage', async () => {
  const client = await loadClient()
  assert.equal(client.DASHBOARD_STATE_KEY, 'dsh-learning:view:dashboard')
  const storage = memoryStorage()
  assert.deepEqual(client.readDashboardPrefs(storage), DEFAULTS)
  assert.equal(client.writeDashboardPrefs({
    cwd: 'E:/Work/Project', lessons: { 'E:/Work/Project': 'a', 'E:/Work/Bad': 5, '': 'x' },
    tab: 'history', period: '90',
  }, storage), true)
  const saved = JSON.parse(storage.map.get(client.DASHBOARD_STATE_KEY))
  assert.deepEqual(saved, {
    cwd: 'E:/Work/Project', lessons: { 'E:/Work/Project': 'a' }, tab: 'history', period: '90',
  })
  assert.deepEqual(client.readDashboardPrefs(storage), {
    cwd: 'E:/Work/Project', lessons: { 'E:/Work/Project': 'a' }, tab: 'history', period: '90',
  })
  storage.setItem(client.DASHBOARD_STATE_KEY, '{битый')
  assert.deepEqual(client.readDashboardPrefs(storage), DEFAULTS)
  storage.setItem(client.DASHBOARD_STATE_KEY, JSON.stringify({
    cwd: 5, lessons: ['a'], tab: 'nope', period: '365',
  }))
  assert.deepEqual(client.readDashboardPrefs(storage), DEFAULTS)
  storage.setItem(client.DASHBOARD_STATE_KEY, JSON.stringify({ cwd: 'E:/x', lessons: { 'E:/x': 'a' }, tab: 'graph', period: '7' }))
  assert.deepEqual(client.readDashboardPrefs(storage), {
    cwd: 'E:/x', lessons: { 'E:/x': 'a' }, tab: 'graph', period: '7',
  })

  const broken = {
    getItem() { throw new Error('нет доступа') },
    setItem() { throw new Error('нет доступа') },
  }
  assert.deepEqual(client.readDashboardPrefs(broken), DEFAULTS)
  assert.equal(client.writeDashboardPrefs({ tab: 'errors' }, broken), false)
  assert.deepEqual(client.readDashboardPrefs(null), DEFAULTS)
  assert.equal(client.writeDashboardPrefs({ tab: 'errors' }, null), false)
})

test('formatting helpers stay honest for missing and invalid values', async () => {
  const client = await loadClient()
  assert.equal(client.formatDashboardDate(null), '—')
  assert.equal(client.formatDashboardDate(undefined), '—')
  assert.equal(client.formatDashboardDate(''), '—')
  assert.equal(client.formatDashboardDate('не дата'), 'не дата')
  const formatted = client.formatDashboardDate('2026-06-10T12:00:00Z')
  assert.equal(typeof formatted, 'string')
  assert.notEqual(formatted, '—')
  assert.match(formatted, /\d/)
  const dateOnly = client.formatDashboardDate('2026-06-10T12:00:00Z', { time: false, year: true })
  assert.equal(typeof dateOnly, 'string')
  assert.match(dateOnly, /\d/)
  assert.equal(client.formatDashboardPercent(0), '0%')
  assert.equal(client.formatDashboardPercent(0.5), '50%')
  assert.equal(client.formatDashboardPercent(1), '100%')
  assert.equal(client.formatDashboardPercent(null), '—')
  assert.equal(client.formatDashboardPercent(undefined), '—')
})

test('plan step status and next action separate the lesson scale from graph statuses', async () => {
  const client = await loadClient()
  assert.equal(client.planStepStatus({ done: true }).label, 'Пройдено')
  assert.equal(client.planStepStatus({ done: true }).symbol, '✓')
  assert.equal(client.planStepStatus({ done: false, debt: 2 }).label, 'Требует повторения')
  assert.equal(client.planStepStatus({ done: false, needsReexplain: true }).label, 'Требует повторения')
  assert.equal(client.planStepStatus({ done: false, predicted: true }).label, 'В работе')
  assert.equal(client.planStepStatus({ done: false, askedCount: 2 }).label, 'В работе')
  assert.equal(client.planStepStatus({ done: false }).label, 'Не начато')
  assert.equal(client.planStepStatus(null).label, 'Не начато')
  assert.equal(client.planStepStatus({ done: false, debt: 1, predicted: true }).label, 'Требует повторения',
    'долг важнее признака «в работе»')

  assert.match(client.planStepNextAction({ debt: 2 }), /Повторить ошибку/)
  assert.match(client.planStepNextAction({ pending: { answer: 'x' } }), /ожидает оценки/)
  assert.match(client.planStepNextAction({}), /прогноз/)
  assert.match(client.planStepNextAction({ predicted: true }), /Проверить понимание/)
  assert.match(client.planStepNextAction({ predicted: true, done: true }), /Шаг пройден/)
  assert.match(client.planStepNextAction({ predicted: true, done: true }, { hasReviewIdeas: true }),
    /требует повторения/)
})

test('dashboard summary reads real counts and does not invent values for empty data', async () => {
  const client = await loadClient()
  const empty = client.dashboardSummary(null)
  assert.equal(empty.hasLesson, false)
  assert.equal(empty.period, '30')
  assert.equal(empty.nodesTotal, 0)
  assert.equal(empty.nodesDone, 0)
  assert.equal(empty.progressPercent, null)
  assert.equal(empty.attempts, 0)
  assert.equal(empty.errors, 0)
  assert.equal(empty.successRate, null)
  assert.equal(empty.hasPractice, false)
  assert.equal(empty.reviewCount, 0)
  const summary = client.dashboardSummary({
    lesson: { id: 'a' },
    summary: {
      scope: 'lesson', period: '7', nodesDone: 2, nodesTotal: 5, progressPercent: 40,
      reviewCount: 3, propositionCount: 4, uncheckedCount: 1, attempts: 6, errors: 2,
      successes: 4, successRate: 4 / 6,
    },
  })
  assert.equal(summary.hasLesson, true)
  assert.equal(summary.scope, 'lesson')
  assert.equal(summary.period, '7')
  assert.equal(summary.scopeLabel, 'за 7 дней')
  assert.equal(summary.nodesDone, 2)
  assert.equal(summary.nodesTotal, 5)
  assert.equal(summary.progressPercent, 40)
  assert.equal(summary.reviewCount, 3)
  assert.equal(summary.attempts, 6)
  assert.equal(summary.errors, 2)
  assert.equal(summary.hasPractice, true)
  assert.ok(Math.abs(summary.successRate - 4 / 6) < 1e-9)
  const noLesson = client.dashboardSummary({
    lesson: null, summary: { scope: 'all', period: '365', nodesDone: 'x', attempts: NaN },
  })
  assert.equal(noLesson.hasLesson, false)
  assert.equal(noLesson.scope, 'all')
  assert.equal(noLesson.period, '30')
  assert.equal(noLesson.progressPercent, null)
  assert.equal(noLesson.successRate, null)
  assert.equal(noLesson.attempts, 0)
  const allScope = client.dashboardSummary({
    lesson: null, lessons: [{ id: 'a' }], summary: { scope: 'all', attempts: 2, errors: 1 },
  })
  assert.equal(allScope.hasLesson, true, 'режим «все уроки» при наличии уроков — не пустая папка')
  assert.equal(allScope.scope, 'all')
  assert.equal(allScope.hasPractice, true)
})

test('next dashboard action follows D5 rules and scopes due ideas to the lesson', async () => {
  const client = await loadClient()
  const base = {
    lesson: {
      id: 'a', approved: true, saved: false,
      nodes: [{ id: 'n1', title: 'Шаг 1', done: false, predicted: true }, { id: 'n2', title: 'Шаг 2', done: true }],
    },
    propositions: [
      { id: 'p1', text: 'Идея 1', status: 'review', lessonIds: ['a'] },
      { id: 'p2', text: 'Идея 2', status: 'review', lessonIds: ['b'] },
      { id: 'p3', text: 'Идея 3', status: 'ready', lessonIds: ['a'] },
    ],
    summary: { scope: 'lesson', reviewCount: 0, nodesDone: 1, nodesTotal: 2, attempts: 0, errors: 0 },
  }
  const noLesson = client.nextDashboardAction({ ...base, lesson: null })
  assert.match(noLesson.label, /Начните урок/)
  assert.equal(noLesson.tab, 'learning')

  const unapproved = client.nextDashboardAction({ ...base, lesson: { ...base.lesson, approved: false } })
  assert.match(unapproved.label, /План урока ещё не согласован/)
  assert.equal(unapproved.tab, 'learning')

  const due = client.nextDashboardAction({
    ...base, summary: { ...base.summary, reviewCount: 1 },
  })
  assert.match(due.label, /Повторить 1 идею: «Идея 1»/)
  assert.ok(!due.label.includes('Идея 2'), 'чужая идея не попадает в охват урока')
  assert.equal(due.tab, 'review')

  const dueAll = client.nextDashboardAction({
    ...base, summary: { ...base.summary, scope: 'all', reviewCount: 2 },
  })
  assert.match(dueAll.label, /Повторить 2 идеи/)
  assert.ok(dueAll.label.includes('Идея 1') && dueAll.label.includes('Идея 2'))

  const step = client.nextDashboardAction(base)
  assert.match(step.label, /Следующий шаг урока: «Шаг 1»/)
  assert.equal(step.tab, 'learning')

  const notSaved = client.nextDashboardAction({
    ...base, lesson: { ...base.lesson, nodes: [{ id: 'n1', title: 'Шаг 1', done: true }] },
  })
  assert.match(notSaved.label, /Все шаги пройдены/)
  assert.equal(notSaved.tab, 'learning')

  const saved = client.nextDashboardAction({
    ...base,
    lesson: { ...base.lesson, saved: true, nodes: [{ id: 'n1', title: 'Шаг 1', done: true }] },
  })
  assert.match(saved.label, /Всё повторено/)
  assert.equal(saved.practice, true)
  assert.equal(saved.button, 'Потренироваться')
  assert.equal(saved.tab, 'review')
})

test('node recent activity links probes and practice through sources for the current lesson', async () => {
  const client = await loadClient()
  const data = {
    lesson: { id: 'a' },
    sources: [
      { lesson: 'a', node: 'n1', proposition: 'p1' },
      { lesson: 'b', node: 'n1', proposition: 'p2' },
    ],
    propositions: [{ id: 'p3', text: 'Идея 3', source: { lesson: 'a', node: 'n1' } }],
    practice: [
      { at: '2026-06-01T10:00:00Z', targets: ['p1'], lessonIds: ['a'], solved: false, confidence: null, hints: 0, problem: 'Задача 1' },
      { at: '2026-06-02T10:00:00Z', targets: ['p2'], lessonIds: ['b'], solved: true, confidence: 90, problem: 'Чужая задача' },
      { at: '2026-06-03T10:00:00Z', targets: ['p3'], lessonIds: ['a'], solved: true, confidence: null, hints: 1, problem: 'Задача 3' },
      { at: '2026-06-04T10:00:00Z', targets: ['p1'], lesson: 'b', solved: true, problem: 'Другой урок' },
      { at: '2026-06-05T10:00:00Z', targets: ['p1'], lessonIds: [], solved: true, problem: 'Неоднозначная' },
      { at: 'не дата', targets: ['p1'], solved: true, problem: 'Битая' },
    ],
  }
  const node = { id: 'n1', probes: [{ skill: 'n1', result: 'верно', confidence: null }] }
  const rows = client.nodeRecentActivity(data, node)
  assert.equal(rows.length, 4)
  assert.equal(rows[0].kind, 'practice')
  assert.equal(rows[0].problem, 'Задача 3')
  assert.equal(rows[0].result, 'верно')
  assert.equal(rows[0].confidence, null)
  assert.equal(rows[0].hints, 1)
  assert.equal(rows[1].problem, 'Задача 1')
  assert.equal(rows[1].result, 'НЕВЕРНО')
  assert.equal(rows[1].confidence, null)
  assert.ok(rows.every(row => row.problem !== 'Чужая задача'), 'практика другого урока не попадает в идею')
  assert.ok(rows.every(row => row.problem !== 'Другой урок'), 'явный lesson другого урока тоже отсекается')
  assert.ok(rows.every(row => row.problem !== 'Неоднозначная'), 'неоднозначная практика не относится к уроку')
  assert.ok(rows.some(row => row.kind === 'probe' && row.result === 'верно' && row.at === null))
  assert.equal(client.nodeRecentActivity(data, node, 2).length, 2)
  assert.equal(client.nodeRecentActivity(data, { id: 'missing', probes: [] }).length, 0)
  assert.equal(client.nodeRecentActivity(null, { id: 'n1', probes: [{ result: 'верно' }] }).length, 1)
})

test('practice request names only the selected idea and lesson in Russian', async () => {
  const client = await loadClient()
  assert.equal(client.PRACTICE_SOURCE, 'learningPractice')
  const idea = client.buildPracticeRequest({
    lessonId: 'lesson-1', lessonTopic: 'Дроби',
    propositionId: 'p7', propositionText: 'Сложение дробей',
  })
  assert.match(idea, /Потренируй меня/)
  assert.match(idea, /p7/)
  assert.match(idea, /Сложение дробей/)
  assert.match(idea, /lesson-1/)
  assert.match(idea, /Дроби/)
  assert.match(idea, /Решение заранее не показывай/)

  const lesson = client.buildPracticeRequest({ lessonId: 'lesson-1', lessonTopic: 'Дроби' })
  assert.match(lesson, /Потренируй меня по уроку/)
  assert.match(lesson, /lesson-1/)
  assert.match(lesson, /Дроби/)
  assert.ok(!lesson.includes('p7'), 'запрос по уроку не подставляет чужую идею')

  assert.equal(client.buildPracticeRequest({}), '')
  assert.equal(client.buildPracticeRequest(null), '')
  assert.equal(client.buildPracticeRequest({ propositionId: 'плохой id <x>' }), '',
    'небезопасный id не попадает в запрос')
  const longId = 'l'.repeat(128)
  assert.ok(client.buildPracticeRequest({ lessonId: longId }).includes(longId),
    'валидный id урока до 128 символов сохраняется')
  assert.equal(client.buildPracticeRequest({ lessonId: 'l'.repeat(129) }), '',
    'чересчур длинный id отклоняется')

  const long = client.buildPracticeRequest({
    propositionId: 'p1', propositionText: 'строка\nс\tтабом ' + 'я'.repeat(500),
  })
  assert.ok(!long.includes('\n') && !long.includes('\t'), 'управляющие символы заменены')
  assert.ok(long.includes('строка с табом'))
  assert.ok(long.length < 700, 'длинный текст ограничен')
})

test('practice capability is read lazily and tolerates missing services', async () => {
  const client = await loadClient()
  assert.deepEqual(client.practiceCapability(null), { canSend: false, canOpen: false })
  const services = {
    sessions: { using() {} },
    uiWorkspace: { openSession() {} },
  }
  assert.deepEqual(client.practiceCapability({ get: name => services[name] }),
    { canSend: true, canOpen: true })
  assert.deepEqual(client.practiceCapability({ get: () => { throw new Error('нет сервиса') } }),
    { canSend: false, canOpen: false })
  let reads = 0
  const late = { get: name => { reads += 1; return name === 'sessions' ? {} : { openSession() {} } } }
  assert.deepEqual(client.practiceCapability(late), { canSend: false, canOpen: true },
    'сервис без using не считается доступным')
  assert.equal(reads, 2)
})

test('practice send uses sessions.using and the session-scoped conversation only', async () => {
  const client = await loadClient()
  const calls = []
  const sent = []
  const sessions = {
    using(target, options, operation) {
      calls.push({ target, options })
      return Promise.resolve(operation({
        binding: {
          session: { getSnapshot: () => ({ openState: 'open' }) },
          ctx: {
            get: name => (name === 'conversation' ? { send: async text => { sent.push(text) } } : undefined),
          },
        },
      }))
    },
  }
  const appCtx = { get: key => (key === 'sessions' ? sessions : undefined) }
  const ok = await client.sendPracticeRequest(appCtx, 'session-1', '  Потренируй меня  ')
  assert.equal(ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].target, 'session-1')
  assert.equal(calls[0].options.source, 'learningPractice')
  assert.deepEqual(sent, ['Потренируй меня'])

  await assert.rejects(client.sendPracticeRequest(null, 'session-1', 'текст'), error => error.code === 'practiceUnavailable')
  await assert.rejects(client.sendPracticeRequest({ get: () => undefined }, 'session-1', 'текст'),
    error => error.code === 'practiceUnavailable')
  await assert.rejects(client.sendPracticeRequest(appCtx, 'session-1', '   '), error => error.code === 'practiceRequest')
  await assert.rejects(client.sendPracticeRequest(appCtx, '', 'текст'), error => error.code === 'practiceSession')
})

test('practice send refuses non-open, foreign and conversation-less sessions', async () => {
  const client = await loadClient()
  const makeCtx = ({ snapshot = { openState: 'open' }, conversation = true, rejectWith } = {}) => {
    const sent = []
    const sessions = {
      using(target, options, operation) {
        if (rejectWith) return Promise.reject(rejectWith)
        return Promise.resolve(operation({
          binding: {
            session: { getSnapshot: () => snapshot },
            ctx: {
              get: name => (name === 'conversation' && conversation
                ? { send: async text => { sent.push(text) } } : undefined),
            },
          },
        }))
      },
    }
    return { sent, ctx: { get: name => (name === 'sessions' ? sessions : undefined) } }
  }

  const closed = makeCtx({ snapshot: { openState: 'error' } })
  await assert.rejects(client.sendPracticeRequest(closed.ctx, 'session-1', 'текст'),
    error => error.code === 'practiceSession')
  assert.deepEqual(closed.sent, [], 'в неоткрытую сессию сообщение не уходит')

  const noConversation = makeCtx({ conversation: false })
  await assert.rejects(client.sendPracticeRequest(noConversation.ctx, 'session-1', 'текст'),
    error => error.code === 'practiceUnavailable')

  const foreign = makeCtx({ rejectWith: new Error('sessions.retain: unknown session session-x') })
  await assert.rejects(client.sendPracticeRequest(foreign.ctx, 'session-x', 'текст'),
    /unknown session/)
})

test('opening a practice session and copying text degrade honestly', async () => {
  const client = await loadClient()
  const opened = []
  const ctx = { get: name => (name === 'uiWorkspace' ? { openSession: id => opened.push(id) } : undefined) }
  assert.equal(client.openPracticeSession(ctx, 'session-1'), true)
  assert.deepEqual(opened, ['session-1'])
  assert.equal(client.openPracticeSession(ctx, ''), false)
  assert.equal(client.openPracticeSession(null, 'session-1'), false)
  assert.equal(client.openPracticeSession({ get: () => ({ openSession() { throw new Error('нет') } }) }, 'session-1'), false)

  const copied = []
  const nav = { clipboard: { writeText: async text => { copied.push(text) } } }
  assert.equal(await client.copyPracticeText('текст', nav), true)
  assert.deepEqual(copied, ['текст'])
  assert.equal(await client.copyPracticeText('', nav), false)
  assert.equal(await client.copyPracticeText('текст', null), false)
  assert.equal(await client.copyPracticeText('текст', { clipboard: { writeText: async () => { throw new Error('нет доступа') } } }), false)
})

test('practice failure notice stays Russian and never leaks internal API errors', async () => {
  const client = await loadClient()
  const unavailable = client.practiceFailureNotice({
    code: 'practiceUnavailable', message: 'Отправка сообщения со страницы недоступна в этой версии DSH.',
  })
  assert.match(unavailable, /Отправка из страницы недоступна/)
  assert.match(unavailable, /Скопируйте текст запроса/)
  assert.ok(!/conversation|session|error/i.test(unavailable.replace(/DSH/g, '')),
    'технических деталей DSH в сообщении нет')

  const session = client.practiceFailureNotice({
    code: 'practiceSession', message: 'Сессия не открыта или недоступна для отправки.',
  })
  assert.match(session, /Сессия не открыта/)
  assert.match(session, /Скопируйте текст запроса/)

  const foreign = client.practiceFailureNotice(new Error('sessions.retain: unknown session session-x'))
  assert.match(foreign, /Не удалось отправить запрос в сессию/)
  assert.ok(!foreign.includes('sessions.retain') && !foreign.includes('session-x'),
    'английский текст DSH не попадает в UI')
  assert.match(client.practiceFailureNotice(null), /^Не удалось отправить запрос в сессию/)
})
