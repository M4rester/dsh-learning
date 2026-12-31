import test from 'node:test'
import assert from 'node:assert/strict'
import { nextReview } from '../lib/store.js'
import { buildAnalytics } from '../lib/dashboard.js'
import {
  DEFAULT_PERIOD, PERIODS, errorsByIdea, historyRows, inPeriod, knowledgeStatus, lessonIdsForPractice,
  lessonSummary, localDayRange, normalizePeriod, periodStart, periodStats, propositionsForLesson,
  reviewGroups, statusCounts,
} from '../lib/analytics.js'

const NOW = new Date('2026-06-10T12:00:00Z')

test('knowledgeStatus follows D3 and treats unspecified confidence as unspecified', () => {
  const history = [{ at: '2026-06-10T11:00:00Z', solved: true, hints: 0, confidence: null }]
  const fresh = nextReview(null, history[0], new Date(history[0].at))
  assert.equal(fresh.streak, 1, 'confidence: null не понижает серию как 0 или 50')
  assert.equal(knowledgeStatus([], null, NOW), 'unchecked')
  assert.equal(knowledgeStatus(undefined, undefined, NOW), 'unchecked')
  assert.equal(knowledgeStatus(history, fresh, NOW), 'learned')
  assert.equal(knowledgeStatus(history, null, NOW), 'review', 'срок отсутствует — требует повторения')
  const expired = nextReview(null, history[0], new Date('2026-05-01T00:00:00Z'))
  assert.equal(knowledgeStatus(history, expired, NOW), 'review')
  const failed = nextReview(null, { solved: false, hints: 0, confidence: 90 }, new Date('2026-06-10T11:00:00Z'))
  assert.equal(knowledgeStatus([...history, { at: '2026-06-10T11:30:00Z', solved: false }], failed, NOW), 'review')
  const hinted = nextReview(null, { solved: true, hints: 1, confidence: 100 }, new Date('2026-06-10T11:30:00Z'))
  assert.equal(knowledgeStatus(history, hinted, NOW), 'review', 'подсказка обнуляет серию и срок равен моменту практики')
  const unsure = nextReview(null, { solved: true, hints: 0, confidence: 40 }, new Date('2026-06-10T11:30:00Z'))
  assert.equal(knowledgeStatus(history, unsure, NOW), 'review', 'низкая уверенность тоже обнуляет серию')
  assert.equal(knowledgeStatus(history, { due: 'not-a-date' }, NOW), 'review')
  assert.equal(knowledgeStatus(history, { due: new Date(NOW.getTime() + 1).toISOString() }, NOW), 'learned')
  assert.equal(knowledgeStatus(history, { due: NOW.toISOString() }, NOW), 'review', 'срок ровно сейчас уже наступил')
})

test('buildAnalytics applies practice history in at order even when the log is out of order', () => {
  const practice = [
    { attempt: 'later', at: '2026-06-10T10:00:00Z', targets: ['p1'], solved: true, hints: 0, confidence: null },
    { attempt: 'earlier', at: '2026-06-09T10:00:00Z', targets: ['p1'], solved: false, hints: 0, confidence: null },
  ]
  const { enriched, schedule, practiceRows } = buildAnalytics({
    propositions: [{ id: 'p1', text: 'Идея' }],
    practice,
    now: new Date('2026-06-10T12:00:00Z'),
  })
  assert.equal(schedule.p1.last, '2026-06-10T10:00:00Z')
  assert.equal(schedule.p1.streak, 1)
  assert.equal(schedule.p1.due, '2026-06-11T10:00:00.000Z')
  assert.equal(enriched[0].status, 'learned')
  assert.equal(enriched[0].lastPractice.at, '2026-06-10T10:00:00Z')
  assert.deepEqual(practiceRows.map(row => row.attempt), ['later', 'earlier'])
})

test('reviewGroups uses local day boundaries, sorts by due and keeps unchecked separate', () => {
  const now = new Date(2026, 5, 10, 12, 0, 0)
  const { start } = localDayRange(now)
  const overdueLater = new Date(start.getTime() - 1000).toISOString()
  const overdueEarlier = new Date(start.getTime() - 7200000).toISOString()
  const today = new Date(start.getTime() + 3600000).toISOString()
  const upcoming = new Date(start.getTime() + 24 * 3600000 + 3600000).toISOString()
  const props = [
    { id: 'p1', status: 'review', review: { due: overdueLater } },
    { id: 'p0', status: 'review', review: { due: overdueEarlier } },
    { id: 'p2', status: 'learned', review: { due: today } },
    { id: 'p3', status: 'learned', review: { due: upcoming } },
    { id: 'p4', status: 'unchecked', review: null },
    { id: 'p5', status: 'review', review: { due: 'bad' } },
  ]
  const groups = reviewGroups(props, { now })
  assert.deepEqual(groups.overdue.map(row => row.id), ['p0', 'p1'])
  assert.deepEqual(groups.today.map(row => row.id), ['p2'])
  assert.deepEqual(groups.upcoming.map(row => row.id), ['p3'])
  assert.deepEqual(groups.unscheduled.map(row => row.id), ['p5'], 'отсутствие срока — не просрочка')
  assert.deepEqual(groups.unchecked.map(row => row.id), ['p4'])
  assert.deepEqual(reviewGroups([], { now }), { overdue: [], today: [], upcoming: [], unscheduled: [], unchecked: [] })
  assert.deepEqual(reviewGroups(null, { now }).overdue, [])
})

test('statusCounts and propositionsForLesson work on empty and mixed data', () => {
  assert.deepEqual(statusCounts([]), { learned: 0, review: 0, unchecked: 0, total: 0 })
  assert.deepEqual(statusCounts(null), { learned: 0, review: 0, unchecked: 0, total: 0 })
  assert.deepEqual(statusCounts([
    { status: 'learned' }, { status: 'review' }, { status: 'learned' }, { status: 'unchecked' }, { status: 'unknown' }, null,
  ]), { learned: 2, review: 1, unchecked: 1, total: 4 })
  const props = [
    { id: 'p1', lessonIds: ['a'] }, { id: 'p2', lessonIds: ['a', 'b'] }, { id: 'p3', lessonIds: ['b'] }, { id: 'p4' },
  ]
  assert.deepEqual(propositionsForLesson(props, 'a').map(p => p.id), ['p1', 'p2'])
  assert.deepEqual(propositionsForLesson(props, 'b').map(p => p.id), ['p2', 'p3'])
  assert.deepEqual(propositionsForLesson(props, 'c'), [])
  assert.deepEqual(propositionsForLesson(props, null).map(p => p.id), ['p1', 'p2', 'p3', 'p4'])
  assert.deepEqual(propositionsForLesson([...props, { id: 'p5', lessonIds: ['all'] }], 'all').map(p => p.id), ['p5'],
    'строка all — обычный id урока, а не «все»')
})

test('lessonIdsForPractice prefers explicit lesson and resolves legacy only unambiguously', () => {
  const sources = [
    { lesson: 'L1', node: 'n1', proposition: 'p1' },
    { lesson: 'L1', node: 'n1', proposition: 'p2' },
    { lesson: 'L2', node: 'n1', proposition: 'p3' },
  ]
  assert.deepEqual(lessonIdsForPractice({ lesson: 'L9', targets: ['p3'] }, sources), ['L9'])
  assert.deepEqual(lessonIdsForPractice({ targets: ['p1', 'p2'] }, sources), ['L1'])
  assert.deepEqual(lessonIdsForPractice({ targets: ['p1', 'p3'] }, sources), [], 'цели из разных уроков неоднозначны')
  assert.deepEqual(lessonIdsForPractice({ targets: ['p1', 'p404'] }, sources), [], 'неизвестная цель делает запись неоднозначной')
  assert.deepEqual(lessonIdsForPractice({ targets: [] }, sources), [])
  assert.deepEqual(lessonIdsForPractice({}, sources), [])
  assert.deepEqual(lessonIdsForPractice(null, null), [])
  assert.deepEqual(lessonIdsForPractice({ lesson: '', targets: ['p1'] }, sources), ['L1'])
})

test('periods 7/30/90/all use only real practice inside the window', () => {
  assert.deepEqual(PERIODS, ['7', '30', '90', 'all'])
  assert.equal(DEFAULT_PERIOD, '30')
  assert.equal(normalizePeriod(undefined), '30')
  assert.equal(normalizePeriod('7'), '7')
  assert.equal(normalizePeriod('365'), null)
  assert.throws(() => periodStats([], { period: '365', now: NOW }), /Недопустимый период/)
  const practice = [
    { attempt: 'a1', at: '2026-06-09T12:00:00Z', targets: ['p1'], solved: true, confidence: null, lesson: 'L1' },
    { attempt: 'a2', at: '2026-06-01T12:00:00Z', targets: ['p1'], solved: false, confidence: 50, lesson: 'L1' },
    { attempt: 'a3', at: '2026-05-01T12:00:00Z', targets: ['p1'], solved: true, confidence: 90, lesson: 'L1' },
    { attempt: 'a4', at: '2026-01-01T12:00:00Z', targets: ['p1'], solved: false, lesson: 'L1' },
    { attempt: 'a5', at: '2026-06-09T12:00:00Z', targets: ['p2'], solved: true, lesson: 'L2' },
    { attempt: 'legacy', at: '2026-06-09T12:00:00Z', targets: ['p1'], solved: true },
    { attempt: 'ambiguous', at: '2026-06-09T12:00:00Z', targets: ['p1', 'p2'], solved: true },
  ]
  const sources = [
    { lesson: 'L1', node: 'n1', proposition: 'p1' },
    { lesson: 'L2', node: 'n1', proposition: 'p2' },
  ]
  const all7 = periodStats(practice, { period: '7', now: NOW, sources })
  assert.equal(all7.attempts, 4)
  assert.equal(all7.successes, 4)
  assert.equal(all7.errors, 0)
  assert.equal(all7.successRate, 1)
  assert.equal(all7.from, periodStart('7', NOW).toISOString())
  assert.equal(periodStats(practice, { period: '30', now: NOW, sources }).attempts, 5)
  assert.equal(periodStats(practice, { period: '30', now: NOW, sources }).errors, 1)
  assert.equal(periodStats(practice, { period: '90', now: NOW, sources }).attempts, 6)
  const all = periodStats(practice, { period: 'all', now: NOW, sources })
  assert.equal(all.attempts, 7)
  assert.equal(all.errors, 2)
  assert.equal(all.from, null)
  const l1 = periodStats(practice, { lessonId: 'L1', period: '30', now: NOW, sources })
  assert.equal(l1.attempts, 3, 'явный lesson и старые записи с неоднозначными целями')
  assert.equal(l1.errors, 1)
  const l2 = periodStats(practice, { lessonId: 'L2', period: '30', now: NOW, sources })
  assert.equal(l2.attempts, 1)
  const empty = periodStats([], { period: '30', now: NOW })
  assert.deepEqual({ attempts: empty.attempts, errors: empty.errors, successRate: empty.successRate },
    { attempts: 0, errors: 0, successRate: null })
  assert.equal(inPeriod('bad', '30', NOW), false)
  assert.equal(inPeriod('bad', 'all', NOW), true)
  assert.equal(inPeriod('2026-06-10T12:00:01Z', '30', NOW), false, 'будущая запись не входит в окно')
})

test('errorsByIdea groups failed practice by idea with last task and respects scope/period', () => {
  const props = [
    { id: 'p1', text: 'Идея 1', lessonIds: ['L1'] },
    { id: 'p2', text: 'Идея 2', lessonIds: ['L1'] },
    { id: 'p3', text: 'Идея 3', lessonIds: ['L2'] },
  ]
  const practice = [
    { attempt: 'a1', at: '2026-06-01T10:00:00Z', targets: ['p1'], solved: false, problem: 'Задача 1', confidence: 40, hints: 0, lesson: 'L1' },
    { attempt: 'a2', at: '2026-06-05T10:00:00Z', targets: ['p1', 'p2'], solved: false, problem: 'Задача 2', confidence: null, hints: 1, lesson: 'L1' },
    { attempt: 'a3', at: '2026-06-06T10:00:00Z', targets: ['p1'], solved: true, problem: 'Задача 3', lesson: 'L1' },
    { attempt: 'a4', at: '2026-06-06T11:00:00Z', targets: ['p3'], solved: false, problem: 'Задача 4', lesson: 'L2' },
    { attempt: 'a5', at: '2026-01-01T11:00:00Z', targets: ['p2'], solved: false, problem: 'Старая', lesson: 'L1' },
    { attempt: 'a6', at: '2026-06-06T12:00:00Z', targets: ['p404'], solved: false, problem: 'Без идеи', lesson: 'L1' },
  ]
  const errors = errorsByIdea(practice, props, [], { lessonId: 'L1', period: '30', now: NOW })
  assert.deepEqual(errors.map(row => row.id), ['p1', 'p404', 'p2'])
  assert.equal(errors[0].errors, 2)
  assert.equal(errors[0].text, 'Идея 1')
  assert.deepEqual(errors[0].lessonIds, ['L1'])
  assert.deepEqual(errors[0].last, {
    at: '2026-06-05T10:00:00Z', attempt: 'a2', problem: 'Задача 2', confidence: null, hints: 1,
  })
  assert.equal(errors[1].errors, 1)
  assert.equal(errors[1].text, null)
  assert.equal(errors[2].errors, 1)
  assert.equal(errors[2].last.at, '2026-06-05T10:00:00Z')
  const all = errorsByIdea(practice, props, [], { period: 'all', now: NOW })
  assert.equal(all.find(row => row.id === 'p2').errors, 2)
  assert.throws(() => errorsByIdea([], [], [], { period: 'nope', now: NOW }), /Недопустимый период/)
})

test('historyRows combines graded practice and unfinished attempts with filters', () => {
  const sources = [
    { lesson: 'L1', node: 'n1', proposition: 'p1' },
    { lesson: 'L2', node: 'n1', proposition: 'p2' },
  ]
  const props = [
    { id: 'p1', text: 'Идея 1' }, { id: 'p2', text: 'Идея 2' },
  ]
  const practice = [
    { attempt: 'a1', at: '2026-06-01T10:00:00Z', targets: ['p1'], solved: true, confidence: null, hints: 0, lesson: 'L1' },
    { attempt: 'a2', at: '2026-06-02T10:00:00Z', targets: ['p1'], solved: false, confidence: 20, hints: 1, lesson: 'L1' },
  ]
  const attempts = [
    { attempt: 'a1', problem: 'Задача 1', at: '2026-06-01T09:00:00Z', lesson: 'L1' },
    { attempt: 'a2', problem: 'Задача 2', at: '2026-06-02T09:00:00Z', lesson: 'L1' },
    { attempt: 'a3', problem: 'Ожидает', at: '2026-06-03T09:00:00Z', answered: true, lesson: 'L1' },
    { attempt: 'a4', problem: 'Не начата', at: '2026-06-04T09:00:00Z', answered: false, lesson: 'L2' },
    { attempt: 'a4', problem: 'Не начата', at: '2026-06-04T09:05:00Z', answered: false, hint: true, lesson: 'L2' },
    { attempt: 'old', problem: 'Без урока', at: '2026-01-02T09:00:00Z', answered: true },
  ]
  const rows = historyRows(practice, attempts, props, sources, { period: 'all', now: NOW })
  assert.deepEqual(rows.map(row => `${row.kind}:${row.attempt}:${row.result}`), [
    'attempt:a4:unfinished', 'attempt:a3:waiting', 'practice:a2:error', 'practice:a1:success', 'attempt:old:waiting',
  ])
  const practiceRow = rows.find(row => row.attempt === 'a1')
  assert.equal(practiceRow.problem, 'Задача 1')
  assert.deepEqual(practiceRow.ideas, [{ id: 'p1', text: 'Идея 1' }])
  assert.equal(practiceRow.confidence, null)
  assert.deepEqual(practiceRow.lessonIds, ['L1'])
  assert.equal(rows.find(row => row.attempt === 'a4').hints, 1)
  assert.deepEqual(historyRows(practice, attempts, props, sources, { lessonId: 'L2', period: 'all', now: NOW })
    .map(row => row.attempt), ['a4'])
  assert.deepEqual(historyRows(practice, attempts, props, sources, { period: '30', now: NOW })
    .map(row => row.attempt), ['a4', 'a3', 'a2', 'a1'])
  assert.deepEqual(historyRows(practice, attempts, props, sources, { period: 'all', result: 'error', now: NOW })
    .map(row => row.attempt), ['a2'])
  assert.deepEqual(historyRows(practice, attempts, props, sources, { period: 'all', result: 'waiting', now: NOW })
    .map(row => row.attempt), ['a3', 'old'])
  assert.deepEqual(historyRows([], [], props, sources, { now: NOW }), [])
  assert.throws(() => historyRows([], [], [], [], { period: 'x', now: NOW }), /Недопустимый период/)
})

test('historyRows survives malformed rows with null fields', () => {
  const rows = historyRows(
    [{ attempt: 'x', targets: null, at: 'bad', solved: false }, null, { attempt: 'y', at: '2026-06-01T00:00:00Z', targets: ['p1'], solved: true }],
    [{ attempt: 'x', problem: 'Задача', at: 'bad', answered: false },
      { attempt: 'u', problem: 'Ждёт ответа', at: 'bad', answered: false }, { attempt: 'z' }, null],
    [{ id: 'p1', text: 'Идея' }], [], { period: 'all', now: NOW },
  )
  assert.ok(rows.some(row => row.attempt === 'y' && row.result === 'success'))
  assert.ok(rows.some(row => row.attempt === 'x' && row.kind === 'practice' && row.result === 'error'))
  assert.ok(rows.some(row => row.attempt === 'u' && row.kind === 'attempt' && row.result === 'unfinished'))
  assert.ok(!rows.some(row => row.attempt === 'z'), 'пустая строка без условия не выдаётся за попытку')
})

test('lessonSummary separates plan progress, graph statuses and period practice', () => {
  const lesson = { id: 'L1', nodes: [{ id: 'n1', done: true, debt: 0 }, { id: 'n2', done: false, debt: 2 }, { id: 'n3', done: false }] }
  const props = [
    { id: 'p1', status: 'learned', lessonIds: ['L1'] },
    { id: 'p2', status: 'review', lessonIds: ['L1'] },
    { id: 'p3', status: 'unchecked', lessonIds: ['L1'] },
    { id: 'p4', status: 'review', lessonIds: ['L2'] },
  ]
  const practice = [
    { at: '2026-06-09T00:00:00Z', targets: ['p1'], solved: true, lesson: 'L1' },
    { at: '2026-06-08T00:00:00Z', targets: ['p2'], solved: false, lesson: 'L1' },
    { at: '2026-06-08T00:00:00Z', targets: ['p4'], solved: false, lesson: 'L2' },
  ]
  const summary = lessonSummary({ lesson, propositions: props, practice, period: '30', now: NOW })
  assert.equal(summary.scope, 'lesson')
  assert.equal(summary.lessonId, 'L1')
  assert.equal(summary.period, '30')
  assert.equal(summary.nodesDone, 1)
  assert.equal(summary.nodesTotal, 3)
  assert.equal(summary.progressPercent, 33)
  assert.equal(summary.propositionCount, 3)
  assert.deepEqual([summary.learnedCount, summary.reviewCount, summary.uncheckedCount], [1, 1, 1])
  assert.equal(summary.attempts, 2)
  assert.equal(summary.errors, 1)
  assert.equal(summary.successRate, 0.5)
  const all = lessonSummary({ lesson: null, propositions: props, practice, period: 'all', now: NOW })
  assert.equal(all.scope, 'all')
  assert.equal(all.reviewCount, 2)
  assert.equal(all.attempts, 3)
  const empty = lessonSummary({ lesson: { id: 'L9', nodes: [] }, propositions: [], practice: [], now: NOW })
  assert.equal(empty.progressPercent, null, 'нет шагов — не выдаём 0 за реальный прогресс')
  assert.equal(empty.successRate, null)
  assert.equal(empty.nodesTotal, 0)
  assert.throws(() => lessonSummary({ period: 'bad' }), /Недопустимый период/)
})
