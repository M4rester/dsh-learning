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

test('review groups are recalculated by browser-local day and lesson scope', async () => {
  const client = await loadClient()
  const now = new Date(2026, 5, 10, 12, 0, 0)
  const props = [
    { id: 'p1', text: 'Просрочена', status: 'review', lessonIds: ['a'], review: { due: new Date(2026, 5, 9, 23, 0).toISOString() } },
    { id: 'p2', text: 'Сегодня', status: 'review', lessonIds: ['a'], review: { due: new Date(2026, 5, 10, 8, 0).toISOString() } },
    { id: 'p3', text: 'Предстоит', status: 'learned', lessonIds: ['a'], review: { due: new Date(2026, 5, 12, 9, 0).toISOString() } },
    { id: 'p4', text: 'Без срока', status: 'review', lessonIds: ['a'], review: null },
    { id: 'p5', text: 'Не проверялась', status: 'unchecked', lessonIds: ['a'], review: null },
    { id: 'p6', text: 'Чужой урок', status: 'review', lessonIds: ['b'], review: { due: new Date(2026, 5, 8, 9, 0).toISOString() } },
  ]
  const groups = client.dashboardReviewGroups(props, { lessonId: 'a', now })
  assert.deepEqual(groups.overdue.map(p => p.id), ['p1'])
  assert.deepEqual(groups.today.map(p => p.id), ['p2'])
  assert.deepEqual(groups.upcoming.map(p => p.id), ['p3'])
  assert.deepEqual(groups.unscheduled.map(p => p.id), ['p4'])
  assert.deepEqual(groups.unchecked.map(p => p.id), ['p5'])
  const all = client.dashboardReviewGroups(props, { lessonId: null, now })
  assert.deepEqual(all.overdue.map(p => p.id), ['p6', 'p1'], 'в охвате «все» сортировка по сроку')
  const realAll = client.dashboardReviewGroups([
    { id: 'x1', status: 'review', lessonIds: ['all'], review: { due: new Date(2026, 5, 8, 9, 0).toISOString() } },
    { id: 'x2', status: 'review', lessonIds: ['b'], review: { due: new Date(2026, 5, 8, 9, 0).toISOString() } },
  ], { lessonId: 'all', now })
  assert.deepEqual(realAll.overdue.map(p => p.id), ['x1'],
    'реальный урок с id all не превращается в охват «все уроки»')
  const near = client.dashboardReviewGroups([
    { id: 'a1', status: 'review', lessonIds: ['a'], review: { due: new Date(2026, 5, 9, 23, 59, 30).toISOString() } },
    { id: 'a2', status: 'review', lessonIds: ['a'], review: { due: new Date(2026, 5, 10, 0, 0, 30).toISOString() } },
  ], { lessonId: 'a', now })
  assert.deepEqual(near.overdue.map(p => p.id), ['a1'], 'до локальной полуночи — просрочено')
  assert.deepEqual(near.today.map(p => p.id), ['a2'], 'после локальной полуночи — сегодня')
  assert.deepEqual(client.dashboardReviewGroups([], { lessonId: 'a', now }).today, [])
})

test('review reason uses only available data and keeps confidence null as unspecified', async () => {
  const client = await loadClient()
  const now = new Date(2026, 5, 10, 12, 0, 0)
  const past = new Date(2026, 5, 8, 9, 0).toISOString()
  assert.match(client.reviewReason({ status: 'unchecked', lastPractice: null }, now), /Практики по этой идее ещё не было/)
  const error = client.reviewReason({
    status: 'review', review: { due: past },
    lastPractice: { at: new Date(2026, 5, 7, 9, 0).toISOString(), solved: false, hints: 1, confidence: null },
  }, now)
  assert.match(error, /Последняя практика с ошибкой/)
  assert.match(error, /подсказкой/)
  assert.match(error, /Срок повторения наступил/)
  assert.ok(!error.includes('null'), 'null-уверенность не попадает в текст')
  const low = client.reviewReason({
    status: 'review', review: { due: past },
    lastPractice: { at: null, solved: true, hints: 0, confidence: 25 },
  }, now)
  assert.match(low, /Низкая уверенность/)
  assert.match(low, /25%/)
  const hint = client.reviewReason({
    status: 'review', review: { due: past },
    lastPractice: { at: null, solved: true, hints: 2, confidence: 90 },
  }, now)
  assert.match(hint, /была подсказка/)
  assert.ok(!hint.includes('Низкая уверенность'))
  const learned = client.reviewReason({
    status: 'learned', review: { due: new Date(2026, 5, 12, 9, 0).toISOString() },
    lastPractice: { at: null, solved: true, hints: 0, confidence: 80 },
  }, now)
  assert.match(learned, /Плановое повторение/)
  const noDue = client.reviewReason({
    status: 'review', review: null,
    lastPractice: { at: null, solved: true, hints: 0, confidence: null },
  }, now)
  assert.match(noDue, /Срок повторения не назначен/)
  assert.equal(client.reviewReason(null), 'Данных об идее нет.')
})

test('history rows combine practice and unfinished attempts with lesson and result filters', async () => {
  const client = await loadClient()
  const now = new Date(2026, 5, 10, 12, 0, 0)
  const data = {
    sources: [
      { lesson: 'a', proposition: 'p1' },
      { lesson: 'b', proposition: 'p2' },
    ],
    propositions: [{ id: 'p1', text: 'Идея 1' }, { id: 'p2', text: 'Идея 2' }],
    practice: [
      { at: new Date(2026, 5, 10, 9, 0).toISOString(), attempt: 't1', targets: ['p1'], solved: true, confidence: null, hints: 0, problem: 'Задача 1', lessonIds: ['a'] },
      { at: new Date(2026, 5, 9, 9, 0).toISOString(), attempt: 't2', targets: ['p2'], solved: false, confidence: 30, hints: 1, problem: 'Задача 2', lessonIds: ['b'] },
      { at: new Date(2026, 5, 8, 9, 0).toISOString(), attempt: 't3', targets: ['p3'], solved: true, problem: 'Старая', lessonIds: [] },
      { at: new Date(2026, 3, 1, 9, 0).toISOString(), attempt: 't4', targets: ['p1'], solved: true, problem: 'Вне периода', lessonIds: ['a'] },
    ],
    attempts: [
      { attempt: 't5', problem: 'Ожидает', answered: true, at: new Date(2026, 5, 10, 10, 0).toISOString(), lesson: 'a' },
      { attempt: 't6', problem: 'Не завершена', at: new Date(2026, 5, 10, 11, 0).toISOString() },
      { attempt: 't1', problem: 'Уже оценена', answered: true, at: new Date(2026, 5, 10, 9, 0).toISOString(), lesson: 'a' },
      { attempt: 't7', at: new Date(2026, 5, 10, 11, 0).toISOString() },
    ],
  }
  const all = client.dashboardHistoryRows(data, { lessonId: null, period: '30', result: 'all', now })
  assert.deepEqual(all.map(row => `${row.kind}:${row.attempt}`),
    ['attempt:t6', 'attempt:t5', 'practice:t1', 'practice:t2', 'practice:t3'])
  const a = client.dashboardHistoryRows(data, { lessonId: 'a', period: '30', result: 'all', now })
  assert.deepEqual(a.map(row => row.attempt), ['t5', 't1'],
    'урок a: практика t1 и ожидающая t5; записи без однозначного урока не попадают')
  const b = client.dashboardHistoryRows(data, { lessonId: 'b', period: '30', result: 'all', now })
  assert.deepEqual(b.map(row => row.attempt), ['t2'])
  assert.deepEqual(client.dashboardHistoryRows(data, { lessonId: null, period: '30', result: 'error', now }).map(row => row.attempt), ['t2'])
  assert.deepEqual(client.dashboardHistoryRows(data, { lessonId: null, period: '30', result: 'waiting', now }).map(row => row.attempt), ['t5'])
  assert.deepEqual(client.dashboardHistoryRows(data, { lessonId: null, period: '30', result: 'unfinished', now }).map(row => row.attempt), ['t6'])
  assert.deepEqual(client.dashboardHistoryRows(data, { lessonId: 'a', period: '7', result: 'success', now }).map(row => row.attempt), ['t1'],
    'период, урок и результат комбинируются')
  const old = client.dashboardHistoryRows(data, { lessonId: null, period: 'all', result: 'all', now })
  assert.ok(old.some(row => row.attempt === 't4'))
  const t1 = old.find(row => row.attempt === 't1')
  assert.equal(t1.confidence, null, 'confidence null сохраняется как «не указано»')
  assert.deepEqual(t1.ideas, [{ id: 'p1', text: 'Идея 1' }])
  assert.equal(old.find(row => row.attempt === 't3').lessonIds.length, 0, 'старая запись без однозначного урока')
  assert.equal(old.find(row => row.attempt === 't6').result, 'unfinished')

  const realAll = client.dashboardHistoryRows({
    propositions: [{ id: 'p1' }, { id: 'p2' }],
    practice: [
      { at: new Date(2026, 5, 10, 9, 0).toISOString(), attempt: 'ta', targets: ['p1'], solved: true, lessonIds: ['all'], problem: 'Урок all' },
      { at: new Date(2026, 5, 10, 9, 0).toISOString(), attempt: 'tb', targets: ['p2'], solved: true, lessonIds: ['b'], problem: 'Урок b' },
    ],
    attempts: [],
  }, { lessonId: 'all', period: '30', result: 'all', now })
  assert.deepEqual(realAll.map(row => row.attempt), ['ta'],
    'реальный урок all не смешивается с остальными уроками')
})

test('next dashboard action handles the all-lessons scope', async () => {
  const client = await loadClient()
  const base = {
    lesson: null,
    lessons: [{ id: 'a', topic: 'A', approved: true, saved: true, nodesDone: 1, nodesTotal: 1 }],
    propositions: [
      { id: 'p1', text: 'Идея 1', status: 'review', lessonIds: ['a'] },
      { id: 'p2', text: 'Идея 2', status: 'learned', lessonIds: ['b'] },
    ],
    summary: { scope: 'all', reviewCount: 0, attempts: 1, errors: 0, nodesDone: 0, nodesTotal: 0 },
  }
  const due = client.nextDashboardAction({ ...base, summary: { ...base.summary, reviewCount: 1 } })
  assert.match(due.label, /Повторить 1 идею по всем урокам: «Идея 1»/)
  assert.equal(due.tab, 'review')
  assert.equal(due.practice, undefined)

  const unapproved = client.nextDashboardAction({
    ...base, lessons: [{ id: 'a', topic: 'A', approved: false, saved: false, nodesDone: 0, nodesTotal: 0 }],
  })
  assert.match(unapproved.label, /план ещё не согласован/)
  assert.equal(unapproved.tab, 'learning')
  assert.equal(unapproved.practice, undefined)

  const inProgress = client.nextDashboardAction({
    ...base, lessons: [{ id: 'a', topic: 'A', approved: true, saved: false, nodesDone: 1, nodesTotal: 3 }],
  })
  assert.match(inProgress.label, /осталось шагов: 2/)
  assert.equal(inProgress.tab, 'learning')
  assert.equal(inProgress.practice, undefined)

  const unsaved = client.nextDashboardAction({
    ...base, lessons: [{ id: 'a', topic: 'A', approved: true, saved: false, nodesDone: 1, nodesTotal: 1 }],
  })
  assert.match(unsaved.label, /объясните материал своими словами/)
  assert.equal(unsaved.tab, 'learning')
  assert.equal(unsaved.practice, undefined)

  const clean = client.nextDashboardAction(base)
  assert.match(clean.label, /Всё повторено по всем урокам/)
  assert.equal(clean.practice, true)
  assert.equal(clean.allLessons, true)
  const none = client.nextDashboardAction({ ...base, lessons: [], summary: { ...base.summary, scope: 'all' } })
  assert.match(none.label, /Начните урок/)
  const text = client.buildPracticeRequest({ allLessons: true })
  assert.match(text, /по идеям из всех уроков/)
  assert.match(text, /Решение заранее не показывай/)
})

test('badges, confidence text, pseudo-all scope and plan debt are explicit', async () => {
  const client = await loadClient()
  assert.deepEqual(client.knowledgeBadge('learned'), { kind: 'done', symbol: '✓', label: 'Изучено' })
  assert.deepEqual(client.knowledgeBadge('review'), { kind: 'review', symbol: '↻', label: 'Требует повторения' })
  assert.deepEqual(client.knowledgeBadge('unchecked'), { kind: 'idle', symbol: '○', label: 'Ещё не проверено' })
  assert.deepEqual(client.HISTORY_RESULTS.map(item => item.value), ['all', 'success', 'error', 'waiting', 'unfinished'])
  assert.equal(client.formatDashboardConfidence(null), 'не указана')
  assert.equal(client.formatDashboardConfidence(undefined), 'не указана')
  assert.equal(client.formatDashboardConfidence(0), '0%')
  assert.equal(client.formatDashboardConfidence(80), '80%')
  assert.equal(client.isPseudoAllLesson([{ id: 'a' }], 'all'), true)
  assert.equal(client.isPseudoAllLesson([{ id: 'all' }], 'all'), false, 'реальный урок all не затеняется')
  assert.equal(client.isPseudoAllLesson([], 'all'), false)
  assert.equal(client.isPseudoAllLesson([{ id: 'a' }], 'a'), false)
  const debt = client.planDebtNodes({ nodes: [
    { id: 'n1', debt: 2 }, { id: 'n2', needsReexplain: true }, { id: 'n3', debt: 0 }, null,
  ] })
  assert.deepEqual(debt.map(node => node.id), ['n1', 'n2'])
  assert.deepEqual(client.planDebtNodes(null), [])
  assert.equal(client.propositionsInScope([{ id: 'p1', lessonIds: ['a'] }, { id: 'p2', lessonIds: ['b'] }], 'a').length, 1)
  assert.equal(client.propositionsInScope([{ id: 'p1' }, { id: 'p2' }], null).length, 2)
  assert.equal(client.propositionsInScope([{ id: 'p1', lessonIds: ['all'] }, { id: 'p2', lessonIds: ['b'] }], 'all').length, 1,
    'id all — обычный id урока')

  const lessons = [{ id: 'a', topic: 'Тема A' }, { id: 'b', topic: 'Тема B' }]
  assert.deepEqual(client.practiceLessonFor({ lesson: { id: 'b', topic: 'Тема B' } }, lessons, ['a']),
    { lessonId: 'b', lessonTopic: 'Тема B' }, 'выбранный урок важнее списка идеи')
  assert.deepEqual(client.practiceLessonFor({ lesson: null }, lessons, ['a']),
    { lessonId: 'a', lessonTopic: 'Тема A' }, 'в охвате «все» берётся единственный урок идеи')
  assert.deepEqual(client.practiceLessonFor({ lesson: null }, lessons, ['a', 'b']),
    { lessonId: '', lessonTopic: '' }, 'неоднозначный урок не подставляется')
  assert.deepEqual(client.practiceLessonFor({ lesson: null }, lessons, []), { lessonId: '', lessonTopic: '' })
})

test('graph layout packs components, flags cycles and missing links, and wraps labels', async () => {
  const client = await loadClient()
  assert.equal(client.GRAPH_LARGE_NODE_LIMIT, 300)
  assert.deepEqual(client.wrapGraphText('короткий текст', 29), ['короткий текст'])
  const wrapped = client.wrapGraphText('a'.repeat(60), 29)
  assert.equal(wrapped.length, 3)
  assert.ok(wrapped.every(line => line.length <= 29))
  const long = client.wrapGraphText('один два три четыре пять шесть семь восемь', 12)
  assert.ok(long.every(line => line.length <= 12))
  assert.ok(long.length > 1)
  assert.deepEqual(client.wrapGraphText('', 10), [''])

  const props = [
    { id: 'p3', text: 'Вывод', status: 'learned' },
    { id: 'p1', text: 'Основа', status: 'review' },
    { id: 'p2', text: 'Середина', status: 'unchecked' },
    { id: 'p4', text: 'Изолированная', status: 'unchecked' },
  ]
  const chains = [
    { premises: ['p1'], conclusion: 'p2' },
    { premises: ['p2'], conclusion: 'p3' },
    { premises: ['p1'], conclusion: 'p2' },
    { premises: ['p3'], conclusion: 'p1' },
    { premises: ['p1'], conclusion: 'p99' },
    { premises: ['p99'], conclusion: 'p3' },
  ]
  const layout = client.buildGraphLayout(props, chains)
  assert.equal(layout.nodes.length, 4)
  assert.equal(layout.edges.length, 3, 'дубль p1→p2 схлопнут')
  assert.equal(layout.missingCount, 2)
  assert.ok(layout.missing.includes('p1→p99'))
  assert.ok(layout.missing.includes('p99→p3'))
  assert.equal(layout.backEdges.length, 1, 'цикл помечен, но рёбра и узлы остаются')
  assert.equal(layout.components, 2, 'тройка связанных + изолированный узел')
  const byId = new Map(layout.nodes.map(node => [node.id, node]))
  assert.ok(byId.get('p1').y > byId.get('p3').y, 'уровень растёт по направлению рёбер')
  assert.ok(byId.get('p2').y > byId.get('p1').y)
  assert.ok(byId.get('p4').x > 240 && byId.get('p4').y >= 0, 'изолированный компонент упакован рядом')
  assert.ok(byId.get('p1').h >= 42 + 18, 'высота узла учитывает строки текста')
  assert.ok(layout.width > 0 && layout.height > 0)
  assert.ok(client.graphEdgePath(layout.edges[0]).startsWith('M '))
  assert.equal(client.graphEdgePath({ a: null, b: null, back: false }), '')
  const empty = client.buildGraphLayout(null, null)
  assert.equal(empty.nodes.length, 0)
  assert.equal(empty.components, 0)
  assert.ok(empty.width >= 1 && empty.height >= 1)
})

test('graph filters, chains, links, history, sources and next actions are pure', async () => {
  const client = await loadClient()
  const props = [
    { id: 'p1', text: 'Переобучение модели', status: 'learned', lessonIds: ['a'] },
    { id: 'p2', text: 'Ёмкость выборки', status: 'review', lessonIds: ['a'] },
    { id: 'p3', text: 'Другая идея', status: 'unchecked', lessonIds: ['b'] },
  ]
  assert.deepEqual(client.graphFilterPropositions(props, { query: 'ПЕРЕОБУЧ' }).map(prop => prop.id), ['p1'])
  assert.deepEqual(client.graphFilterPropositions(props, { query: 'емкость' }).map(prop => prop.id), ['p2'],
    'поиск нечувствителен к регистру и ё/е')
  assert.deepEqual(client.graphFilterPropositions(props, { query: 'p3' }).map(prop => prop.id), ['p3'],
    'поиск по id')
  assert.deepEqual(client.graphFilterPropositions(props, { status: 'review' }).map(prop => prop.id), ['p2'])
  assert.deepEqual(client.graphFilterPropositions(props, { query: 'p', status: 'learned' }).map(prop => prop.id), ['p1'],
    'поиск и статус комбинируются')
  assert.deepEqual(client.graphFilterPropositions(props, { query: 'нет такого' }), [])
  assert.equal(client.graphFilterPropositions(null, {}).length, 0)

  const chains = [
    { premises: ['p1', 'p2'], conclusion: 'p3' },
    { premises: ['p1'], conclusion: 'p2' },
    { premises: ['p2'], conclusion: 'p3' },
    { premises: ['p2'], conclusion: 'p99' },
  ]
  assert.deepEqual(client.graphChainsFor(new Set(['p1', 'p2']), chains), [{ premises: ['p1'], conclusion: 'p2' }])
  assert.deepEqual(client.graphNodeLinks(chains, 'p2'), { prerequisites: ['p1'], dependents: ['p3', 'p99'] })
  assert.deepEqual(client.graphNodeLinks(null, 'p2'), { prerequisites: [], dependents: [] })

  const practice = [
    { at: new Date(2026, 5, 9, 9, 0).toISOString(), targets: ['p1'], solved: true, confidence: null, hints: 0, problem: 'Задача 1', lessonIds: ['a'] },
    { at: new Date(2026, 5, 8, 9, 0).toISOString(), targets: ['p1'], solved: false, confidence: 30, hints: 1, problem: 'Задача 2', lessonIds: ['b'] },
    { at: new Date(2026, 5, 7, 9, 0).toISOString(), targets: ['p2'], solved: false, problem: 'Чужая идея', lessonIds: ['a'] },
  ]
  const history = client.graphNodeHistory(practice, 'p1', 'a')
  assert.deepEqual(history.map(row => row.problem), ['Задача 1'])
  assert.equal(history[0].confidence, null, 'confidence null сохраняется как «не указано»')
  assert.deepEqual(client.graphNodeHistory(practice, 'p1', null).map(row => row.problem), ['Задача 1', 'Задача 2'])
  assert.deepEqual(client.graphNodeHistory(practice, 'p1', 'all'), [], 'урок all — обычный id')
  assert.deepEqual(client.graphNodeHistory(practice, 'nope', null), [])

  assert.match(client.knowledgeNextStep('unchecked'), /Пройдите практику/)
  assert.match(client.knowledgeNextStep('review'), /Повторите идею/)
  assert.match(client.knowledgeNextStep('learned'), /плановой практикой/)

  const sources = client.graphSourceRows(
    { id: 'p1', lessonIds: ['a', 'b'], source: { lesson: 'a', node: 'n1' } },
    [{ lesson: 'a', node: 'n1', proposition: 'p1' }, { lesson: 'b', node: 'n2', proposition: 'p1' }],
    [{ id: 'a', topic: 'Тема A' }],
    ['n1', 'n3'], 'a',
  )
  assert.equal(sources.length, 2)
  assert.deepEqual(sources[0], { lessonId: 'a', topic: 'Тема A', missingLesson: false, node: 'n1', nodeMissing: false })
  assert.equal(sources[1].missingLesson, true, 'исчезнувший урок помечается')
  assert.equal(sources[1].node, 'n2')
  assert.equal(sources[1].nodeMissing, false, 'узел другого урока планом выбранного не проверяется')
  const missingNode = client.graphSourceRows(
    { id: 'p1', lessonIds: ['a'], source: { lesson: 'a', node: 'n9' } },
    [], [{ id: 'a', topic: 'Тема A' }], ['n1'], 'a',
  )
  assert.equal(missingNode[0].nodeMissing, true, 'узел выбранного урока вне его плана помечается')
  assert.equal(client.graphSourceRows(
    { id: 'p1', lessonIds: ['a'], source: { lesson: 'a', node: 'n1' } }, [], [{ id: 'a', topic: 'A' }], null, 'a',
  )[0].nodeMissing, false, 'без плана урока отсутствие узла не утверждается')
  assert.deepEqual(client.graphSourceRows(null, null, null), [])
})

test('unknown knowledge status is treated as unchecked consistently', async () => {
  const client = await loadClient()
  assert.deepEqual(client.normalizeKnowledgeStatus('learned'), 'learned')
  assert.deepEqual(client.normalizeKnowledgeStatus(undefined), 'unchecked')
  assert.deepEqual(client.normalizeKnowledgeStatus('сломано'), 'unchecked')
  assert.deepEqual(client.knowledgeBadge('сломано'), { kind: 'idle', symbol: '○', label: 'Ещё не проверено' })
  assert.match(client.knowledgeNextStep('сломано'), /Пройдите практику/)
  const props = [{ id: 'p1', text: 'Идея', status: 'сломано' }]
  assert.deepEqual(client.graphFilterPropositions(props, { status: 'unchecked' }).map(prop => prop.id), ['p1'])
  assert.deepEqual(client.graphFilterPropositions(props, { status: 'learned' }), [])
})

test('graph layout deduplicates nodes and viewport fit is consistent', async () => {
  const client = await loadClient()
  const layout = client.buildGraphLayout([
    { id: 'p1', text: 'Первая' }, { id: 'p1', text: 'Дубль' }, { id: 'p2', text: 'Вторая' },
  ], [{ premises: ['p1'], conclusion: 'p2' }])
  assert.equal(layout.nodes.length, 2, 'дубли узлов отбрасываются')
  assert.equal(layout.nodes.find(node => node.id === 'p1').text, 'Первая')
  assert.equal(layout.edges.length, 1)
  const fit = client.graphViewportFit({ width: 600, height: 400 }, { width: 1000, height: 600 })
  const vbW = 1000 + client.GRAPH_VIEW_PADDING * 2
  const vbH = 600 + client.GRAPH_VIEW_PADDING * 2
  assert.ok(Math.abs(fit.scale - Math.min(600 / vbW, 400 / vbH)) < 1e-9)
  assert.ok(Math.abs(fit.offsetX - (600 - vbW * fit.scale) / 2) < 1e-9)
  assert.equal(client.graphViewportFit(null, null).scale, 1)
})

test('graph layout handles a synthetic graph above the large threshold', async () => {
  const client = await loadClient()
  const props = Array.from({ length: 320 }, (_, index) => ({
    id: 'p' + index,
    text: 'Идея номер ' + index,
    status: index % 3 === 0 ? 'learned' : index % 3 === 1 ? 'review' : 'unchecked',
  }))
  const chains = []
  for (let index = 1; index < 320; index++) {
    chains.push({ premises: ['p' + (index - 1)], conclusion: 'p' + index })
  }
  const started = Date.now()
  const layout = client.buildGraphLayout(props, chains)
  const elapsed = Date.now() - started
  assert.ok(props.length > client.GRAPH_LARGE_NODE_LIMIT)
  assert.equal(layout.nodes.length, 320)
  assert.equal(layout.edges.length, 319)
  assert.equal(layout.backEdges.length, 0)
  assert.equal(layout.components, 1)
  assert.ok(elapsed < 5000, `раскладка 320 узлов заняла ${elapsed} мс`)
  assert.ok(layout.width >= 240 && layout.height > 0)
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

test('reminder request builder and status metadata follow the server contract', async () => {
  const client = await loadClient()
  assert.deepEqual(client.buildReminderRequest('disable', { cwd: 'E:/A', time: 'bad', timeZone: 'bad' }),
    { action: 'disable', cwd: 'E:/A' })
  assert.deepEqual(client.buildReminderRequest('enable', { cwd: 'E:/A', time: ' 09:30 ', timeZone: ' Europe/Moscow ' }),
    { action: 'enable', cwd: 'E:/A', time: '09:30', timeZone: 'Europe/Moscow' })
  assert.deepEqual(client.buildReminderRequest('update', { cwd: 'E:/A', time: '09:30', timeZone: 'UTC' }),
    { action: 'update', cwd: 'E:/A', time: '09:30', timeZone: 'UTC' })
  assert.equal(client.buildReminderRequest('enable', { cwd: 'E:/A', time: '9:30', timeZone: 'UTC' }), null)
  assert.equal(client.buildReminderRequest('enable', { cwd: 'E:/A', time: '24:00', timeZone: 'UTC' }), null)
  assert.equal(client.buildReminderRequest('enable', { cwd: 'E:/A', time: '09:30', timeZone: 'Mars/Olympus' }), null)
  assert.equal(client.buildReminderRequest('enable', { cwd: 'E:/A', time: '09:30' }), null)
  assert.equal(client.buildReminderRequest('nope', { cwd: 'E:/A' }), null)
  assert.equal(client.buildReminderRequest('enable', { cwd: 5, time: '09:30', timeZone: 'UTC' }).cwd, '')
  assert.deepEqual(client.reminderStatusMeta({ state: 'active' }), { kind: 'done', label: 'Включено' })
  assert.deepEqual(client.reminderStatusMeta({ state: 'orphaned' }), { kind: 'review', label: 'Задача не найдена' })
  assert.deepEqual(client.reminderStatusMeta({ state: 'paused' }), { kind: 'review', label: 'На паузе' })
  assert.deepEqual(client.reminderStatusMeta({ state: 'error' }), { kind: 'error', label: 'Ошибка проверки' })
  assert.deepEqual(client.reminderStatusMeta({ state: 'disabled' }), { kind: 'idle', label: 'Выключено' })
  assert.deepEqual(client.reminderStatusMeta({ state: 'unavailable' }), { kind: 'idle', label: 'Недоступно' })
  assert.deepEqual(client.reminderStatusMeta(null), { kind: 'idle', label: 'Нет данных' })
  assert.deepEqual(client.reminderTaskLines(null), [])
  assert.deepEqual(client.reminderTaskLines({ status: 'active' }), [])
  const lines = client.reminderTaskLines({
    status: 'ended',
    scheduledAt: '2026-06-10T06:00:00Z',
    lastDelivery: { deliveredAt: '2026-06-09T06:00:00Z' },
  })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^Последняя доставка: /)
  assert.equal(lines.some(line => line.startsWith('Следующее срабатывание')), false)
  assert.equal(client.reminderTaskLines({ status: 'active', scheduledAt: '2026-06-10T06:00:00Z' })[0]
    .startsWith('Следующее срабатывание'), true)
  assert.match(client.reminderTaskLines({ status: 'paused' })[0], /на паузе/)
  assert.deepEqual(client.reminderTaskLines({
    status: 'paused', scheduledAt: '2026-06-10T06:00:00Z',
  }).some(line => line.startsWith('Следующее срабатывание')), false, 'у задания на паузе scheduledAt — не будущее срабатывание')
  assert.equal(typeof client.browserReminderTimeZone(), 'string')
  assert.ok(client.browserReminderTimeZone().length > 0)
  assert.equal(client.normalizeReminderTimeInput('07:05'), '07:05')
  assert.equal(client.normalizeReminderTimeInput('07:05:30'), '07:05:30')
  assert.equal(client.normalizeReminderTimeInput('07:05:30.500'), '07:05:30.500')
  assert.equal(client.normalizeReminderTimeInput('07:05:60'), null)
  assert.deepEqual(client.buildReminderRequest('update', { cwd: 'E:/A', time: '09:30:15', timeZone: 'UTC' }),
    { action: 'update', cwd: 'E:/A', time: '09:30:15', timeZone: 'UTC' })
  assert.equal(client.normalizeReminderTimeZoneInput('Europe/Moscow'), 'Europe/Moscow')
})

test('progress practice rows combine period, lesson scope, legacy sources and confidence null', async () => {
  const client = await loadClient()
  const now = new Date(2026, 11, 31, 12, 0, 0)
  const at = (month, day, hour = 9) => new Date(2026, month, day, hour, 0, 0).toISOString()
  const data = {
    lessons: [{ id: 'a', topic: 'Тема A' }, { id: 'b', topic: 'Тема B' }],
    lesson: { id: 'a' },
    practice: [
      { at: at(11, 31), solved: true, lessonIds: ['a'], confidence: null, targets: ['p1'] },
      { at: at(11, 30), solved: false, lessonIds: ['b'], confidence: null, targets: ['p2'] },
      { at: at(11, 29), solved: true, targets: ['p3'], confidence: null }, // legacy: p3 → lesson a
      { at: at(11, 20), solved: false, targets: ['p1', 'p2'] }, // неоднозначно: только «все уроки»
      { at: at(11, 31, 10), solved: true, lessonIds: [] }, // не привязано к уроку
      { at: at(10, 1), solved: false, lessonIds: ['a'] }, // вне 30, внутри 90
      { at: 'not-a-date', solved: true, lessonIds: ['a'] },
      null,
    ],
    sources: [
      { proposition: 'p1', lesson: 'a' }, { proposition: 'p2', lesson: 'b' }, { proposition: 'p3', lesson: 'a' },
    ],
  }
  const ids = rows => rows.map(row => row.at)
  const a30 = client.progressPracticeRows(data, { lessonId: 'a', period: '30', now })
  assert.equal(a30.length, 2, 'современная запись урока и legacy через targets→sources')
  assert.deepEqual(ids(a30).sort(), [at(11, 29), at(11, 31)].sort())
  assert.equal(a30.some(row => row.confidence === null), true, 'confidence: null не исключает запись')
  assert.equal(client.progressPracticeRows(data, { lessonId: 'a', period: '90', now }).length, 3)
  assert.equal(client.progressPracticeRows(data, { lessonId: 'a', period: 'all', now }).length, 3)
  assert.equal(client.progressPracticeRows(data, { lessonId: 'b', period: '30', now }).length, 1)
  assert.equal(client.progressPracticeRows(data, { lessonId: 'all', period: '30', now }).length, 5,
    'неоднозначные и непривязанные записи входят только в охват «все уроки»')
  assert.equal(client.progressPracticeRows(data, { lessonId: 'all', period: 'all', now }).length, 6)
  assert.equal(client.progressPracticeRows(data, { lessonId: '', period: '30', now }).length, 5,
    'null/пустой охват — все уроки, как в аналитике T05')

  const realAll = {
    lessons: [{ id: 'all', topic: 'Настоящий all' }, { id: 'b' }],
    lesson: { id: 'all' },
    practice: [
      { at: at(11, 31), solved: true, lessonIds: ['all'] },
      { at: at(11, 31), solved: true, lessonIds: ['b'] },
    ],
  }
  assert.deepEqual(client.progressPracticeRows(realAll, { lessonId: 'all', period: '30', now }).map(r => r.lessonIds[0]), ['all'],
    'реальный урок с id all не затеняется псевдо-охватом')
  assert.equal(client.progressScopeLessonId({ lessons: [{ id: 'a' }], lesson: null }, 'all'), null)
  assert.equal(client.progressScopeLessonId(realAll, 'all'), 'all')
  assert.equal(client.progressScopeLessonId({ lessons: [], lesson: { id: 'a' } }, ''), null)
  assert.equal(client.progressScopeLessonId(data, null), null)
  assert.equal(client.progressScopeLessonId(data, 'a'), 'a')
  assert.equal(client.progressScopeLessonId(data, 'b'), 'b', 'явный id урока не подменяется data.lesson')
})

test('progress day series keeps only real days and never invents zero points', async () => {
  const client = await loadClient()
  const now = new Date(2026, 11, 31, 12, 0, 0)
  const at = (month, day, hour = 9) => new Date(2026, month, day, hour, 0, 0).toISOString()
  const rows = [
    { at: at(11, 31, 9), solved: true },
    { at: at(11, 31, 10), solved: false },
    { at: at(11, 29, 10), solved: true },
    { at: at(11, 20, 10), solved: true },
    { at: at(9, 1, 10), solved: true },
    { at: 'bad', solved: true },
    null,
  ]
  const week = client.progressDaySeries(rows, { period: '7', now })
  assert.deepEqual(week.days.map(day => day.key), ['2026-12-29', '2026-12-31'],
    'дни без практики — разрыв, а не нулевой столбец')
  assert.equal(week.days[1].attempts, 2)
  assert.equal(week.days[1].successes, 1)
  assert.equal(week.days[1].errors, 1)
  assert.equal(week.days[1].rate, 0.5)
  assert.equal(week.days[0].rate, 1)
  assert.equal(week.days[1].key, client.progressDayKey(new Date(2026, 11, 31, 9).getTime()))
  assert.equal(week.from, new Date(now.getTime() - 7 * 86400000).toISOString(),
    'окно оси — выбранный период, даже если практика началась позже')
  assert.equal(week.to, now.toISOString())

  const month = client.progressDaySeries(rows, { period: '30', now })
  assert.deepEqual(month.days.map(day => day.key), ['2026-12-20', '2026-12-29', '2026-12-31'])
  const all = client.progressDaySeries(rows, { period: 'all', now })
  assert.deepEqual(all.days.map(day => day.key), ['2026-10-01', '2026-12-20', '2026-12-29', '2026-12-31'])
  assert.equal(Date.parse(all.from), Date.parse(at(9, 1, 10)), 'для all окно начинается с первой записи')
  assert.match(all.days[0].label, /2026/, 'для all подпись дня содержит год')
  assert.deepEqual(client.progressDaySeries([], { period: '30', now }), {
    period: '30', from: null, to: now.toISOString(), days: [],
  })
  const bogus = client.progressDaySeries([{ at: 'bad', solved: true }, null], { period: 'all', now })
  assert.deepEqual(bogus.days, [])
  assert.equal(client.progressDayKey('not-a-date'), null)
  assert.equal(client.progressDayFromKey('2026-12-31').getDate(), 31)
  assert.equal(client.progressDayFromKey('bad'), null)
})

test('progress status distribution is current, scoped and separate from history', async () => {
  const client = await loadClient()
  const data = {
    lessons: [{ id: 'a' }, { id: 'b' }],
    lesson: { id: 'a' },
    propositions: [
      { id: 'p1', status: 'learned', lessonIds: ['a'] },
      { id: 'p2', status: 'review', lessonIds: ['a'] },
      { id: 'p3', status: 'unchecked', lessonIds: ['a', 'b'] },
      { id: 'p4', status: 'unknown-status', lessonIds: ['a'] },
      { id: 'p5', status: 'learned', lessonIds: ['b'] },
    ],
  }
  const a = client.progressStatusSeries(data, { lessonId: 'a' })
  assert.equal(a.total, 4)
  assert.deepEqual(a.rows.map(row => [row.id, row.count]), [['learned', 1], ['review', 1], ['unchecked', 2]])
  assert.equal(a.rows[0].share, 0.25)
  assert.equal(a.rows[0].symbol, '✓')
  assert.equal(a.rows[1].label, 'Требует повторения')
  assert.equal(a.rows[2].kind, 'idle')
  const all = client.progressStatusSeries(data, { lessonId: 'all' })
  assert.equal(all.total, 5)
  assert.deepEqual(all.rows.map(row => row.count), [2, 1, 2])
  const empty = client.progressStatusSeries({ lessons: [{ id: 'a' }], propositions: [] }, { lessonId: 'a' })
  assert.equal(empty.total, 0)
  assert.equal(empty.rows.every(row => row.share === null), true, 'без идей доля — не 0, а null')
  const realAll = client.progressStatusSeries({
    lessons: [{ id: 'all' }],
    propositions: [
      { id: 'x1', status: 'learned', lessonIds: ['all'] },
      { id: 'x2', status: 'review', lessonIds: ['b'] },
    ],
  }, { lessonId: 'all' })
  assert.equal(realAll.total, 1, 'реальный урок all не становится охватом «все»')
})

test('progress review queue buckets by local days and separates unscheduled ideas', async () => {
  const client = await loadClient()
  const now = new Date(2026, 5, 10, 12, 0, 0)
  const due = (month, day, hour) => new Date(2026, month, day, hour, 0, 0).toISOString()
  const props = [
    { id: 'p1', text: 'Просрочена', status: 'review', lessonIds: ['a'], review: { due: due(5, 9, 23) } },
    { id: 'p2', text: 'Сегодня', status: 'review', lessonIds: ['a'], review: { due: due(5, 10, 8) } },
    { id: 'p3', text: 'Через два дня', status: 'learned', lessonIds: ['a'], review: { due: due(5, 13, 9) } },
    { id: 'p4', text: 'Через пять дней', status: 'learned', lessonIds: ['a'], review: { due: due(5, 16, 9) } },
    { id: 'p5', text: 'Через двенадцать дней', status: 'learned', lessonIds: ['a'], review: { due: due(5, 23, 9) } },
    { id: 'p6', text: 'Через сорок пять дней', status: 'learned', lessonIds: ['a'], review: { due: due(6, 26, 9) } },
    { id: 'p7', text: 'Без срока', status: 'review', lessonIds: ['a'], review: null },
    { id: 'p8', text: 'Не проверена', status: 'unchecked', lessonIds: ['a'], review: null },
    { id: 'p9', text: 'Другой урок', status: 'review', lessonIds: ['b'], review: { due: due(5, 9, 9) } },
  ]
  const data = { lessons: [{ id: 'a' }, { id: 'b' }], lesson: { id: 'a' }, propositions: props }
  const a = client.progressQueueSeries(data, { lessonId: 'a', now })
  assert.equal(a.empty, false)
  assert.equal(a.scheduledTotal, 6)
  assert.deepEqual(a.counts, { overdue: 1, today: 1, upcoming: 4, unchecked: 1, unscheduled: 1 })
  assert.deepEqual(a.buckets.map(bucket => [bucket.id, bucket.count]),
    [['overdue', 1], ['today', 1], ['next3', 1], ['next7', 1], ['next30', 1], ['later', 1]])
  assert.deepEqual(a.buckets[0].ideas.map(idea => idea.id), ['p1'])
  assert.equal(a.buckets[0].label, 'Просрочено')
  assert.equal(a.maxCount, 1)

  const all = client.progressQueueSeries({ ...data, lesson: null }, { lessonId: 'all', now })
  assert.equal(all.scheduledTotal, 7, 'чужой урок попадает только в охват «все»')
  assert.equal(all.counts.overdue, 2)
  assert.equal(all.buckets[0].ideas.length, 2)

  const boundary = client.progressQueueSeries({
    lessons: [{ id: 'a' }],
    lesson: { id: 'a' },
    propositions: [
      { id: 'b1', status: 'review', lessonIds: ['a'], review: { due: new Date(2026, 5, 9, 23, 59, 59).toISOString() } },
      { id: 'b2', status: 'review', lessonIds: ['a'], review: { due: new Date(2026, 5, 10, 0, 0, 1).toISOString() } },
      { id: 'b3', status: 'learned', lessonIds: ['a'], review: { due: new Date(2026, 5, 11, 0, 0, 1).toISOString() } },
    ],
  }, { lessonId: 'a', now })
  assert.deepEqual(boundary.buckets.map(bucket => bucket.count).slice(0, 3), [1, 1, 1],
    'границы суток локальные: до полуночи — просрочено, после — сегодня, сразу после конца суток — 1–3 дня')

  const empty = client.progressQueueSeries({
    lessons: [{ id: 'a' }],
    lesson: { id: 'a' },
    propositions: [{ id: 'u1', status: 'unchecked', lessonIds: ['a'], review: null }],
  }, { lessonId: 'a', now })
  assert.equal(empty.empty, true)
  assert.equal(empty.scheduledTotal, 0)
  assert.equal(empty.counts.unchecked, 1)
  assert.equal(empty.buckets.every(bucket => bucket.count === 0), true)
})

test('progress point captions, line segments and empty reasons stay honest', async () => {
  const client = await loadClient()
  const now = new Date(2026, 5, 10, 12, 0, 0)
  const due = (month, day, hour) => new Date(2026, month, day, hour, 0, 0).toISOString()
  const series = client.progressDaySeries([
    { at: new Date(2026, 5, 8, 9, 0).toISOString(), solved: true },
    { at: new Date(2026, 5, 8, 10, 0).toISOString(), solved: false },
    { at: new Date(2026, 5, 10, 9, 0).toISOString(), solved: true },
  ], { period: '7', now })
  assert.equal(client.progressDayCaption(series, null), null)
  assert.equal(client.progressDayCaption(series, 'missing').found, false)
  assert.match(client.progressDayCaption(series, 'missing').text, /вне периода/)
  const caption = client.progressDayCaption(series, '2026-06-08')
  assert.equal(caption.found, true)
  assert.equal(caption.attempts, 2)
  assert.equal(caption.successes, 1)
  assert.equal(caption.errors, 1)
  assert.equal(caption.rate, 0.5)
  assert.match(caption.text, /попыток: 2/)
  assert.match(caption.text, /успешно: 1/)
  assert.match(caption.text, /ошибок: 1/)
  assert.match(caption.text, /50%/)

  const segments = client.progressRateSegments(series.days)
  assert.equal(segments.length, 2, 'пропуск 9 июня рвёт линию')
  assert.deepEqual(segments.map(segment => segment.map(day => day.key)), [
    ['2026-06-08'], ['2026-06-10'],
  ])
  const consecutive = client.progressRateSegments([
    { key: '2026-06-08' }, { key: '2026-06-09' }, { key: '2026-06-10' },
  ])
  assert.equal(consecutive.length, 1)
  assert.equal(consecutive[0].length, 3)
  assert.deepEqual(client.progressRateSegments([]), [])

  const queue = client.progressQueueSeries({
    lessons: [{ id: 'a' }],
    lesson: { id: 'a' },
    propositions: [
      { id: 'p1', text: 'Первая идея', status: 'review', lessonIds: ['a'], review: { due: due(5, 9, 9) } },
      { id: 'p2', text: 'Вторая идея', status: 'review', lessonIds: ['a'], review: { due: due(5, 9, 10) } },
      { id: 'p3', text: 'Третья идея', status: 'review', lessonIds: ['a'], review: { due: due(5, 9, 11) } },
      { id: 'p4', text: 'Четвёртая идея', status: 'review', lessonIds: ['a'], review: { due: due(5, 9, 12) } },
    ],
  }, { lessonId: 'a', now })
  assert.equal(client.progressQueueCaption(queue, null), null)
  const queueCaption = client.progressQueueCaption(queue, 'overdue')
  assert.equal(queueCaption.count, 4)
  assert.match(queueCaption.text, /Просрочено · 4 идеи/)
  assert.match(queueCaption.text, /«Первая идея» \(срок /, 'подпись содержит срок идеи')
  assert.match(queueCaption.text, /и ещё…/, 'длинный список сворачивается')
  assert.match(client.progressQueueCaption(queue, 'today').text, /идей нет/)

  const statusesWithIdeas = { total: 2 }
  assert.match(client.progressQueueEmptyText({ total: 0 }, { counts: { unchecked: 0 } }), /Идей в графе ещё нет/)
  assert.match(client.progressQueueEmptyText(statusesWithIdeas, { counts: { unchecked: 2 } }), /Проверенных идей пока нет/)
  assert.match(client.progressQueueEmptyText(statusesWithIdeas, { counts: { unchecked: 0, unscheduled: 2 } }),
    /срок повторения не назначен/, 'проверенные идеи без срока не выдаются за непроверенные')

  const unscheduledOnly = client.progressQueueSeries({
    lessons: [{ id: 'a' }],
    lesson: { id: 'a' },
    propositions: [{ id: 'p1', status: 'review', lessonIds: ['a'], review: null }],
  }, { lessonId: 'a', now })
  assert.equal(unscheduledOnly.empty, true)
  assert.equal(unscheduledOnly.counts.unscheduled, 1)
  assert.equal(unscheduledOnly.scheduledTotal, 0)
})

test('next action navigation matches the tab and button for each overview state', async () => {
  const client = await loadClient()
  const lesson = {
    id: 'a', approved: true, saved: false,
    nodes: [{ id: 'n1', title: 'Шаг', done: false, predicted: true }],
  }
  const summary = { scope: 'lesson', reviewCount: 0, nodesDone: 0, nodesTotal: 1, attempts: 0, errors: 0 }
  const allSummary = { scope: 'all', reviewCount: 0, nodesDone: 0, nodesTotal: 0, attempts: 0, errors: 0 }
  const lessonList = [
    { id: 'a', topic: 'Тема A', approved: true, saved: true, nodesDone: 1, nodesTotal: 1 },
    { id: 'b', topic: 'Тема B', approved: true, saved: true, nodesDone: 1, nodesTotal: 1 },
  ]
  const base = { lessons: lessonList, lesson, propositions: [], summary }
  const allScope = { lessons: lessonList, lesson: null, propositions: [], summary: allSummary }
  const cases = [
    ['нет урока', { lesson: null, lessons: [], propositions: [], summary: allSummary },
      { tab: 'learning', button: 'К разделу «Обучение»', label: /Начните урок/ }],
    ['план не согласован', { ...base, lesson: { ...lesson, approved: false } },
      { tab: 'learning', button: 'К разделу «Обучение»', label: /не согласован/ }],
    ['есть повторения', {
      ...base, propositions: [{ id: 'p1', text: 'Идея', status: 'review', lessonIds: ['a'] }],
      summary: { ...summary, reviewCount: 1 },
    }, { tab: 'review', button: 'К повторению', label: /Повторить 1 идею/ }],
    ['все уроки, есть повторения', {
      ...allScope, propositions: [{ id: 'p1', text: 'Идея', status: 'review', lessonIds: ['a'] }],
      summary: { ...allSummary, reviewCount: 1 },
    }, { tab: 'review', button: 'К повторению', label: /Повторить 1 идею по всем урокам/ }],
    ['все уроки, план не согласован', {
      ...allScope, lessons: [{ id: 'a', topic: 'Тема A', approved: false, saved: false, nodesDone: 0, nodesTotal: 0 }],
    }, { tab: 'learning', button: 'К разделу «Обучение»', label: /план ещё не согласован/ }],
    ['все уроки, остались шаги', {
      ...allScope, lessons: [{ id: 'a', topic: 'Тема A', approved: true, saved: false, nodesDone: 1, nodesTotal: 3 }],
    }, { tab: 'learning', button: 'К разделу «Обучение»', label: /осталось шагов: 2/ }],
    ['все уроки, урок не сохранён', {
      ...allScope, lessons: [{ id: 'a', topic: 'Тема A', approved: true, saved: false, nodesDone: 1, nodesTotal: 1 }],
    }, { tab: 'learning', button: 'К разделу «Обучение»', label: /объясните материал своими словами/ }],
    ['все уроки, повторений нет', allScope,
      { tab: 'review', button: 'Потренироваться', label: /Всё повторено по всем урокам/, practice: true, allLessons: true }],
    ['следующий шаг', base,
      { tab: 'learning', button: 'К уроку', label: /Следующий шаг урока: «Шаг»/ }],
    ['шаги пройдены, не сохранено', {
      ...base, lesson: { ...lesson, nodes: [{ id: 'n1', title: 'Шаг', done: true }] },
    }, { tab: 'learning', button: 'К уроку', label: /Все шаги пройдены/ }],
    ['сохранено, практика', {
      ...base, lesson: { ...lesson, saved: true, nodes: [{ id: 'n1', title: 'Шаг', done: true }] },
    }, { tab: 'review', button: 'Потренироваться', label: /Всё повторено/, practice: true }],
    ['план одобрен без шагов', { ...base, lesson: { ...lesson, nodes: [] } },
      { tab: 'learning', button: 'К уроку', label: /Все шаги пройдены/ }],
  ]
  for (const [name, data, expected] of cases) {
    const action = client.nextDashboardAction(data)
    assert.equal(action.tab, expected.tab, `${name}: вкладка`)
    assert.equal(action.button, expected.button, `${name}: кнопка`)
    assert.match(action.label, expected.label, `${name}: текст действия`)
    assert.equal(Boolean(action.practice), Boolean(expected.practice), `${name}: практика`)
    if (expected.allLessons) assert.equal(action.allLessons, true, `${name}: охват всех уроков`)
    if (action.practice) assert.equal(action.tab, 'review', `${name}: практика ведёт в «Повторение»`)
    assert.ok(client.DASHBOARD_TABS.some(tab => tab.id === action.tab), `${name}: вкладка существует`)
  }
})

test('dashboard selection update reloads only when lesson or period really changes', async () => {
  const client = await loadClient()
  const state = { lessonId: 'a', period: '30' }
  assert.deepEqual(client.dashboardSelectionUpdate(state, { lessonId: 'a' }), {
    changed: false, lessonId: 'a', period: '30',
  }, 'тот же урок не должен оставлять экран в «Загрузка…»')
  assert.deepEqual(client.dashboardSelectionUpdate(state, { period: '30' }), {
    changed: false, lessonId: 'a', period: '30',
  }, 'тот же период не должен оставлять экран в «Загрузка…»')
  assert.deepEqual(client.dashboardSelectionUpdate(state, { period: '7' }), {
    changed: true, lessonId: 'a', period: '7',
  })
  assert.deepEqual(client.dashboardSelectionUpdate(state, { lessonId: 'all' }), {
    changed: true, lessonId: 'all', period: '30',
  })
  assert.deepEqual(client.dashboardSelectionUpdate(state, { lessonId: '' }), {
    changed: true, lessonId: '', period: '30',
  })
  assert.deepEqual(client.dashboardSelectionUpdate(state, { period: '365' }), {
    changed: false, lessonId: 'a', period: '30',
  }, 'недопустимый период нормализуется к значению по умолчанию')
  assert.deepEqual(client.dashboardSelectionUpdate({ lessonId: '', period: '7' }, { lessonId: null }), {
    changed: false, lessonId: '', period: '7',
  })
  assert.deepEqual(client.dashboardSelectionUpdate({}, {}), { changed: false, lessonId: '', period: '30' })
  assert.deepEqual(client.dashboardSelectionUpdate(null, null), { changed: false, lessonId: '', period: '30' })
  assert.deepEqual(client.dashboardSelectionUpdate(
    { lessonId: 'a', period: '7' }, { lessonId: 'b', period: '90' }), {
    changed: true, lessonId: 'b', period: '90',
  })
  for (const tab of client.DASHBOARD_TABS) {
    assert.equal(client.normalizeDashboardTab(tab.id), tab.id)
    assert.equal(client.normalizeDashboardTab(`unknown-${tab.id}`), 'learning')
  }
})
