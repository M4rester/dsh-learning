import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFile, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { appendLine, createLesson, saveLesson } from '../lib/store.js'
import { dashboardData, dashboardRoute } from '../lib/dashboard.js'
import { workspaceLabel } from '../lib/workspace.js'
import { removeTemp } from '../test-helpers/temp.js'

test('dashboard reads lessons, links practice and computes due reviews', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-dashboard-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  assert.equal((await dashboardData(cwd)).lesson, null)
  await saveLesson(dir, { schemaVersion: 2, topic: 'Тема', nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: true }] })
  await appendLine(dir, 'propositions.jsonl', { id: 'p1', text: 'Идея' })
  await appendLine(dir, 'propositions.jsonl', { id: 'p2', text: 'Другая идея' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a1', problem: 'Задача' })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a1', targets: ['p1'], solved: true, confidence: 90, hints: 0, at: '2026-01-01T00:00:00Z' })
  const data = await dashboardData(cwd, 'learning', new Date('2026-01-01T01:00:00Z'))
  assert.equal(data.lesson.nodes[0].done, true)
  assert.equal(data.practice[0].problem, 'Задача')
  assert.deepEqual(data.due, ['p2'])
})

test('dashboard route restricts access to listed sessions and GET', async () => {
  const route = dashboardRoute({ sessions: { list: () => [] } }, {})
  const request = async (method, url) => {
    let status, body
    await route.handler({ method, url }, {
      writeHead: s => { status = s },
      end: text => { body = JSON.parse(text) },
    })
    return { status, body }
  }
  assert.deepEqual(await request('GET', route.path), { status: 200, body: { workspaces: [] } })
  assert.equal((await request('GET', route.path + '?session=unknown')).status, 404)
  assert.equal((await request('POST', route.path)).status, 405)
})

const NOW = new Date(2026, 5, 10, 12, 0, 0)
const HOUR = 3600000
const DAY = 86400000
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString()

async function seedModern(cwd) {
  const dir = join(cwd, 'learning')
  await createLesson(dir, {
    id: 'a', schemaVersion: 2, topic: 'Урок A', goal: 'Цель A', approved: true, saved: false,
    nodes: [
      { id: 'n1', title: 'Шаг A1', needs: [], done: true, debt: 0, predicted: true },
      { id: 'n2', title: 'Шаг A2', needs: ['n1'], done: false, debt: 2, needGoal: true, predicted: true, asked: ['вопрос'] },
    ],
    probes: [{ skill: 'шаг a1', result: 'верно', confidence: null }],
  }, { sessionId: 's1', now: '2026-06-01T00:00:00Z' })
  await createLesson(dir, {
    id: 'b', schemaVersion: 2, topic: 'Урок B', goal: 'Цель B', approved: false, saved: false,
    nodes: [{ id: 'n1', title: 'Шаг B1', needs: [], done: false }],
  }, { sessionId: 's2', now: '2026-06-02T00:00:00Z' })
  await appendLine(dir, 'propositions.jsonl', { id: 'p1', text: 'Идея A1', source: { lesson: 'a', node: 'n1' } })
  await appendLine(dir, 'propositions.jsonl', { id: 'p2', text: 'Идея B1' })
  await appendLine(dir, 'propositions.jsonl', { id: 'p3', text: 'Идея A3' })
  await appendLine(dir, 'sources.jsonl', { lesson: 'a', node: 'n1', proposition: 'p1' })
  await appendLine(dir, 'sources.jsonl', { lesson: 'b', node: 'n1', proposition: 'p2' })
  await appendLine(dir, 'sources.jsonl', { lesson: 'a', node: 'n2', proposition: 'p3' })
  await appendLine(dir, 'chains.jsonl', { premises: ['p1'], conclusion: 'p3' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a1', problem: 'Задача A', at: ago(HOUR), lesson: 'a' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a3', problem: 'Задача A3', at: ago(3 * DAY) })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a4', problem: 'Общая задача', at: ago(4 * DAY) })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a5', problem: 'Задача A5', at: ago(2 * HOUR), lesson: 'a' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a2', problem: 'Задача B', at: ago(2 * DAY), lesson: 'b' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'aOld', problem: 'Старая', at: ago(100 * DAY), lesson: 'a' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a6', problem: 'Ожидает', at: ago(10 * 60000), answered: true, lesson: 'a' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a7', problem: 'Без ответа', at: ago(5 * 60000), answered: false, lesson: 'b' })
  await appendLine(dir, 'practice.jsonl', { attempt: 'aOld', targets: ['p1'], solved: false, at: ago(100 * DAY), lesson: 'a' })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a4', targets: ['p1', 'p2'], solved: true, at: ago(4 * DAY), hints: 0 })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a3', targets: ['p1'], solved: true, at: ago(3 * DAY), hints: 0 })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a2', targets: ['p2'], solved: false, at: ago(2 * DAY), confidence: 30, lesson: 'b' })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a5', targets: ['p3'], solved: false, at: ago(2 * HOUR), confidence: 20, hints: 0, lesson: 'a' })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a1', targets: ['p1'], solved: true, at: ago(HOUR), confidence: null, hints: 0, lesson: 'a' })
}

test('dashboard v2 scopes statuses, review queue and summary by lesson and period', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-dashboard-v2-'))
  t.after(() => removeTemp(cwd))
  await seedModern(cwd)
  const data = await dashboardData(cwd, 'learning', NOW, { sessionId: 's1', period: '30' })
  assert.equal(data.version, 2)
  assert.equal(data.now, NOW.toISOString())
  assert.deepEqual(data.workspace, { cwd, label: basename(cwd), sessionId: 's1' })
  assert.equal(data.lessons.length, 2)
  assert.deepEqual(data.lessons.map(l => l.topic), ['Урок A', 'Урок B'])
  assert.equal(data.defaultLessonId, 'b')
  assert.equal(data.activeLessonId, 'a')
  assert.equal(data.lesson.id, 'a')
  assert.equal(data.lesson.goal, 'Цель A')
  assert.deepEqual(data.lesson.nodes.map(n => ({ id: n.id, done: n.done, debt: n.debt, askedCount: n.askedCount })),
    [{ id: 'n1', done: true, debt: 0, askedCount: 0 }, { id: 'n2', done: false, debt: 2, askedCount: 1 }])
  assert.equal(data.lesson.nodes[0].probes.length, 1)
  assert.equal(data.lesson.probes.length, 1)
  const props = new Map(data.propositions.map(p => [p.id, p]))
  assert.deepEqual(props.get('p1').lessonIds, ['a'])
  assert.equal(props.get('p1').status, 'learned', 'confidence: null не мешает серии и будущему сроку')
  assert.equal(props.get('p1').review.due, new Date(NOW.getTime() - HOUR + 7 * DAY).toISOString(),
    'серия 3 даёт срок +7 дней от последней практики')
  assert.equal(props.get('p3').status, 'review')
  assert.equal(props.get('p2').status, 'review')
  assert.equal(props.get('p1').practiceCount, 4, 'aOld, a4 без lesson, a3 через sources, a1')
  assert.equal(props.get('p1').errorCount, 1)
  assert.deepEqual(props.get('p1').lastPractice, {
    at: ago(HOUR), attempt: 'a1', solved: true, confidence: null, hints: 0, problem: 'Задача A',
  })
  assert.deepEqual(data.statusCounts, { learned: 1, review: 1, unchecked: 0, total: 2 })
  assert.deepEqual(data.reviewQueue, { overdue: [], today: ['p3'], upcoming: ['p1'], unscheduled: [], unchecked: [] })
  assert.equal(data.summary.scope, 'lesson')
  assert.equal(data.summary.lessonId, 'a')
  assert.equal(data.summary.period, '30')
  assert.equal(data.summary.nodesDone, 1)
  assert.equal(data.summary.nodesTotal, 2)
  assert.equal(data.summary.progressPercent, 50)
  assert.equal(data.summary.propositionCount, 2)
  assert.equal(data.summary.reviewCount, 1)
  assert.equal(data.summary.attempts, 3, 'a3 через sources входит, a4 неоднозначна и не входит')
  assert.equal(data.summary.errors, 1)
  assert.equal(data.summary.successes, 2)
  assert.ok(Math.abs(data.summary.successRate - 2 / 3) < 1e-9)
  assert.deepEqual(data.errorsByIdea.map(row => [row.id, row.errors, row.last.problem]), [['p3', 1, 'Задача A5']])
  assert.deepEqual(data.history.map(row => `${row.kind}:${row.attempt}:${row.result}`),
    ['attempt:a6:waiting', 'practice:a1:success', 'practice:a5:error', 'practice:a3:success'])
  assert.ok(data.due.includes('p2'), 'старая семантика due сохраняется')
  assert.ok(data.due.includes('p3'))
  assert.ok(!data.due.includes('p1'))
  assert.equal(data.chains.length, 1)
  assert.equal(data.sources.length, 3)
  assert.deepEqual(data.practice[0].lessonIds, ['a'])
  assert.equal(data.practice[0].problem, 'Задача A')
  assert.deepEqual(data.practice.find(row => row.attempt === 'a4').lessonIds, [], 'неоднозначная старая запись — только «все»')

  const lessonB = await dashboardData(cwd, 'learning', NOW, { lessonId: 'b', period: '30' })
  assert.equal(lessonB.lesson.id, 'b')
  assert.equal(lessonB.summary.lessonId, 'b')
  assert.equal(lessonB.summary.nodesDone, 0)
  assert.equal(lessonB.summary.progressPercent, 0)
  assert.equal(lessonB.summary.attempts, 1)
  assert.equal(lessonB.summary.errors, 1)
  assert.equal(lessonB.summary.successRate, 0)
  assert.deepEqual(lessonB.statusCounts, { learned: 0, review: 1, unchecked: 0, total: 1 })
  assert.deepEqual(lessonB.reviewQueue, { overdue: ['p2'], today: [], upcoming: [], unscheduled: [], unchecked: [] })

  const all = await dashboardData(cwd, 'learning', NOW, { lessonId: 'all', period: '30' })
  assert.equal(all.lesson, null)
  assert.equal(all.summary.scope, 'all')
  assert.equal(all.summary.propositionCount, 3)
  assert.deepEqual(all.statusCounts, { learned: 1, review: 2, unchecked: 0, total: 3 })
  assert.deepEqual(all.reviewQueue, { overdue: ['p2'], today: ['p3'], upcoming: ['p1'], unscheduled: [], unchecked: [] })
  assert.equal(all.summary.attempts, 5)
  assert.equal(all.summary.errors, 2)

  const week = await dashboardData(cwd, 'learning', NOW, { lessonId: 'all', period: '7' })
  assert.equal(week.summary.period, '7')
  assert.equal(week.summary.attempts, 5, 'aOld вне 7 дней, остальные пять в окне')
  assert.equal(week.summary.errors, 2)
  const empty = await dashboardData(cwd + '-empty', 'learning', NOW)
  assert.equal(empty.lesson, null)
  assert.equal(empty.version, 2)
  assert.deepEqual(empty.lessons, [])
  assert.equal(empty.summary.nodesTotal, 0)
  assert.equal(empty.summary.progressPercent, null)
  assert.equal(empty.summary.successRate, null)
  await assert.rejects(() => dashboardData(cwd, 'learning', NOW, { lessonId: 'missing' }), /Урок не найден/)
  await assert.rejects(() => dashboardData(cwd, 'learning', NOW, { lessonId: 'BAD ID' }), /Недопустимый id урока/)
  await assert.rejects(() => dashboardData(cwd, 'learning', NOW, { period: '1' }), /Недопустимый период/)
})

test('dashboard reads legacy layout without migration and tolerates broken journal lines', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-dashboard-legacy-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, topic: 'Старый урок', goal: 'Старая цель', approved: true, saved: true,
    nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: true }],
  })
  await appendLine(dir, 'propositions.jsonl', { id: 'p1', text: 'Идея 1' })
  await appendLine(dir, 'propositions.jsonl', { id: 'p2', text: 'Идея 2' })
  await appendLine(dir, 'sources.jsonl', { lesson: 'legacy', node: 'n1', proposition: 'p1' })
  await appendLine(dir, 'attempts.jsonl', { attempt: 'a1', problem: 'Задача', at: ago(HOUR) })
  await appendLine(dir, 'practice.jsonl', { attempt: 'a1', targets: ['p1'], solved: true, at: ago(HOUR), hints: 0 })
  await appendFile(join(dir, 'practice.jsonl'), '{битый json\n', 'utf8')
  await appendFile(join(dir, 'practice.jsonl'), '{"attempt":"broken","solved":true,"at":"not-a-date"}\n', 'utf8')
  await appendFile(join(dir, 'practice.jsonl'), 'null\n', 'utf8')
  await appendFile(join(dir, 'practice.jsonl'), '{"attempt":"nodate","targets":["p2"],"solved":true}\n', 'utf8')
  await appendFile(join(dir, 'practice.jsonl'), '{"attempt":"badtargets","targets":"p2","solved":true,"at":"2026-06-10T08:00:00Z"}\n', 'utf8')
  const data = await dashboardData(cwd, 'learning', NOW)
  assert.equal(data.lesson.id, 'legacy')
  assert.equal(data.lessons.length, 1)
  assert.equal(data.lessons[0].id, 'legacy')
  assert.equal(data.lessons[0].legacy, true)
  assert.equal(data.defaultLessonId, 'legacy')
  assert.equal(data.activeLessonId, 'legacy')
  assert.equal(data.lesson.nodes[0].done, true)
  const p1 = data.propositions.find(row => row.id === 'p1')
  assert.deepEqual(p1.lessonIds, ['legacy'])
  assert.equal(p1.status, 'learned')
  assert.equal(p1.lastPractice.confidence, null, 'отсутствующая/неуказанная уверенность — null')
  assert.equal(data.propositions.find(row => row.id === 'p2').status, 'unchecked')
  assert.deepEqual(data.practice.find(row => row.attempt === 'a1').lessonIds, ['legacy'])
  assert.deepEqual(data.due, ['p2'])
  assert.equal(data.summary.lessonId, 'legacy')
  assert.equal(data.summary.nodesDone, 1)
  assert.equal(data.summary.attempts, 1)
  assert.equal(data.summary.errors, 0)
  assert.equal(data.summary.attempts, 1, 'строка с нечисловой целью не привязана к уроку и не попадает в его охват')
  assert.equal(data.practice.some(row => row.attempt === 'broken' || row.attempt === 'nodate'), false)
  assert.equal(data.practice.find(row => row.attempt === 'badtargets').targets.length, 0)
  assert.deepEqual(data.lessons[0].createdAt, null)
  assert.deepEqual(data.lessons[0].updatedAt, null)
})

test('dashboard route supports cwd, legacy session, lesson/period scopes and clean errors', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-dashboard-route-'))
  const other = await mkdtemp(join(tmpdir(), 'dsh-dashboard-other-'))
  t.after(() => removeTemp(cwd))
  t.after(() => removeTemp(other))
  await seedModern(cwd)
  const sessions = [
    { id: 's1', header: { cwd } },
    { id: 's1-duplicate', header: { cwd } },
    { id: 's2', header: { cwd } },
    { id: 's3', header: { cwd: other } },
    { id: 'relative', header: { cwd: 'relative/path' } },
  ]
  const route = dashboardRoute({ sessions: { list: () => sessions } }, {})
  const request = async (method, url) => {
    let status, body
    await route.handler({ method, url }, {
      writeHead: s => { status = s },
      end: text => { body = JSON.parse(text) },
    })
    return { status, body }
  }
  const list = await request('GET', route.path)
  assert.equal(list.status, 200)
  assert.equal(list.body.workspaces.length, 2, 'уникальность по cwd; относительный путь отброшен')
  assert.deepEqual(list.body.workspaces[0], { id: 's1', cwd, label: basename(cwd), sessionId: 's1' })
  assert.ok(!JSON.stringify(list.body).includes('relative/path'))

  const byCwd = await request('GET', route.path + '?cwd=' + encodeURIComponent(cwd) + '&period=7')
  assert.equal(byCwd.status, 200)
  assert.equal(byCwd.body.workspace.sessionId, 's1')
  assert.equal(byCwd.body.version, 2)
  assert.equal(byCwd.body.summary.period, '7')
  assert.equal(byCwd.body.lesson.id, 'a')
  assert.equal(byCwd.body.workspace.cwd, cwd)
  const trailing = await request('GET', route.path + '?cwd=' + encodeURIComponent(cwd + sep))
  assert.equal(trailing.status, 200, 'завершающий разделитель нормализуется')
  assert.equal(trailing.body.workspace.sessionId, 's1')
  const bySession = await request('GET', route.path + '?session=s2')
  assert.equal(bySession.status, 200)
  assert.equal(bySession.body.workspace.sessionId, 's2')
  assert.equal(bySession.body.lesson.id, 'b')
  const scoped = await request('GET', route.path + '?cwd=' + encodeURIComponent(cwd) + '&lesson=all&period=all')
  assert.equal(scoped.body.lesson, null)
  assert.equal(scoped.body.summary.scope, 'all')

  const unknownCwd = await request('GET', route.path + '?cwd=' + encodeURIComponent(other + '-nope'))
  assert.equal(unknownCwd.status, 404)
  assert.equal(unknownCwd.body.code, 'cwd')
  assert.match(unknownCwd.body.error, /[А-Яа-я]/)
  assert.equal((await request('GET', route.path + '?cwd=relative%2Fpath')).status, 400)
  assert.equal((await request('GET', route.path + '?cwd=')).status, 400)
  assert.equal((await request('GET', route.path + '?session=unknown')).status, 404)
  assert.equal((await request('GET', route.path + '?session=')).status, 400)
  assert.equal((await request('GET', route.path + '?cwd=' + encodeURIComponent(cwd) + '&period=1')).status, 400)
  assert.equal((await request('GET', route.path + '?cwd=' + encodeURIComponent(cwd) + '&lesson=BAD')).status, 400)
  assert.equal((await request('GET', route.path + '?cwd=' + encodeURIComponent(cwd) + '&lesson=missing')).status, 404)
  assert.equal((await request('POST', route.path + '?cwd=' + encodeURIComponent(cwd))).status, 405)

  await writeFile(join(cwd, 'learning', 'lessons', 'index.json'), '{битый', 'utf8')
  const broken = await request('GET', route.path + '?cwd=' + encodeURIComponent(cwd))
  assert.equal(broken.status, 500)
  assert.deepEqual(broken.body, { error: 'Не удалось загрузить данные обучения', code: 'read' })
  assert.ok(!JSON.stringify(broken.body).includes(cwd), 'ответ об ошибке не раскрывает путь рабочей папки')
})

test('explicit lesson id "all" is not shadowed by the all-lessons scope and label strips separators', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-dashboard-all-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await createLesson(dir, { id: 'all', schemaVersion: 2, topic: 'Урок all', nodes: [] })
  await createLesson(dir, { id: 'z', schemaVersion: 2, topic: 'Урок z', nodes: [] })
  await appendLine(dir, 'propositions.jsonl', { id: 'pAll', text: 'Идея all' })
  await appendLine(dir, 'propositions.jsonl', { id: 'pZ', text: 'Идея z' })
  await appendLine(dir, 'sources.jsonl', { lesson: 'all', node: 'b1', proposition: 'pAll' })
  await appendLine(dir, 'sources.jsonl', { lesson: 'z', node: 'b1', proposition: 'pZ' })
  await appendLine(dir, 'practice.jsonl', { attempt: 'x1', targets: ['pAll'], solved: true, at: ago(HOUR), hints: 0 })
  await appendLine(dir, 'practice.jsonl', { attempt: 'x2', targets: ['pZ'], solved: true, at: ago(HOUR), hints: 0 })
  const scoped = await dashboardData(cwd, 'learning', NOW, { lessonId: 'all' })
  assert.equal(scoped.lesson.id, 'all')
  assert.equal(scoped.summary.scope, 'lesson')
  assert.equal(scoped.summary.lessonId, 'all')
  assert.equal(scoped.summary.propositionCount, 1, 'охват — только урок с id all, а не вся папка')
  assert.equal(scoped.statusCounts.total, 1)
  assert.equal(scoped.summary.attempts, 1)
  assert.deepEqual(scoped.history.map(row => row.attempt), ['x1'])
  assert.equal(workspaceLabel(join(cwd, 'project') + sep), 'project')
  const allLessons = await dashboardData(cwd, 'learning', NOW, { lessonId: 'allx' }).catch(error => error)
  assert.match(String(allLessons.message), /Урок не найден/)
})
