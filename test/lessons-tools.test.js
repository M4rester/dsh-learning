import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addToGraph, createLesson, loadLesson, loadLessonForSession, locked, readLines,
} from '../lib/store.js'
import { migrateLegacy, migrateLegacyLocked } from '../lib/migration.js'
import { loadTools } from '../test-helpers/tools.js'
import { removeTemp } from '../test-helpers/temp.js'

const { apply } = await loadTools()

function harness(cwd, reply = questions => questions.map(question => ({ id: question.id, selected: [] }))) {
  const tools = new Map()
  apply({
    tools: { register: tool => tools.set(tool.name, tool) },
    userQuestions: {
      ask: async ({ questions }) => {
        const answers = reply(questions)
        return { answers: Array.isArray(answers) ? answers : questions.map(question => ({ id: question.id, selected: [] })) }
      },
    },
  })
  const exec = sessionId => ({ callId: 'call-1', agent: { id: sessionId, session: { header: { cwd } } } })
  return {
    tools,
    async call(sessionId, name, args = {}) {
      const tool = tools.get(name)
      if (!tool) throw new Error(`Нет инструмента ${name}`)
      return JSON.parse(await tool.execute(args, exec(sessionId)))
    },
    async list(sessionId) {
      return JSON.parse((await this.call(sessionId, 'learn_lessons')).text)
    },
  }
}

async function newTemp(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-lessons-tools-'))
  t.after(() => removeTemp(cwd))
  return cwd
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

test('learn_lessons lists, creates, selects and isolates session lessons', async t => {
  const cwd = await newTemp(t)
  const h = harness(cwd)
  const dir = join(cwd, 'learning')

  await h.call('s1', 'learn_start', { topic: 'Дроби', goal: 'Складывать дроби' })
  let list = await h.list('s1')
  assert.equal(list.lessons.length, 1)
  const lessonA = list.lessons[0].id
  assert.equal(list.current, lessonA)
  assert.deepEqual(Object.keys(list.lessons[0]).sort(), ['approved', 'goal', 'id', 'nodesDone', 'nodesTotal', 'saved', 'topic'])
  assert.equal(list.lessons[0].topic, 'Дроби')
  assert.equal(list.lessons[0].saved, false)

  assert.match((await h.call('s2', 'learn_start', { topic: 'Проценты', goal: 'Считать проценты' })).text, /незаконченный.*restart/is)
  await h.call('s2', 'learn_start', { topic: 'Проценты', goal: 'Считать проценты', restart: true })
  list = await h.list('s2')
  assert.equal(list.lessons.length, 2)
  const lessonB = list.lessons.find(item => item.topic === 'Проценты').id
  assert.equal(list.current, lessonB)
  assert.equal((await h.list('s1')).current, lessonA, 's1 keeps its own lesson')
  assert.equal((await h.list('s3')).current, lessonA, 'new session falls back to default lesson')
  assert.match((await h.call('s1', 'learn_start')).text, /Текущий урок.*Дроби/s)

  await h.call('s1', 'learn_lessons', { select: lessonB })
  assert.equal((await h.list('s1')).current, lessonB)
  assert.equal((await h.list('s2')).current, lessonB)
  await h.call('s2', 'learn_lessons', { select: lessonA })
  assert.equal((await h.list('s2')).current, lessonA)
  assert.equal((await h.list('s1')).current, lessonB, 'switching s2 does not affect s1')

  await assert.rejects(h.call('s1', 'learn_lessons', { select: 'missing-lesson' }), /не найден/i)
  await assert.rejects(h.call('s1', 'learn_lessons', { select: '../outside' }), /Недопустимый id/)
  await assert.rejects(h.call('s1', 'learn_lessons', { select: 'BadUpper' }), /Недопустимый id/)
  assert.equal((await h.list('s1')).current, lessonB)

  // Состояние выбора хранится в индексе и переживает новую сессию/экземпляр инструментов.
  const again = harness(cwd)
  assert.equal((await again.list('s1')).current, lessonB)
  assert.equal((await again.list('s2')).current, lessonA)
  assert.equal((await again.list('s3')).current, lessonA)

  // Старый урок остаётся доступен со своей историей.
  assert.equal((await loadLesson(dir, lessonA)).topic, 'Дроби')
  assert.equal((await loadLesson(dir, lessonB)).topic, 'Проценты')
  const index = JSON.parse(await readFile(join(dir, 'lessons', 'index.json'), 'utf8'))
  assert.equal(index.lessons.length, 2)
  assert.equal(index.defaultLessonId, lessonA)
  assert.equal(index.sessions.s1.lessonId, lessonB)
  assert.equal(index.sessions.s2.lessonId, lessonA)
})

test('learn_start keeps unfinished/saved rules and restart never archives old lessons', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  const h = harness(cwd)

  await h.call('s1', 'learn_start', { topic: 'Старая', goal: 'Цель' })
  assert.match((await h.call('s1', 'learn_start', { topic: 'Другая', goal: 'Цель 2' })).text, /незаконченный.*restart/is)
  assert.match((await h.call('s1', 'learn_start', { topic: 'Другая' })).text, /goal|restart/i)
  await h.call('s1', 'learn_start', { topic: 'Другая', goal: 'Цель 2', restart: true })
  let list = await h.list('s1')
  assert.equal(list.lessons.length, 2)
  const first = list.lessons.find(item => item.topic === 'Старая')
  assert.ok(first)
  assert.equal(await exists(join(dir, 'archive')), false, 'restart must not archive the old lesson')

  // Сохранённый урок не мешает начать новый без restart и остаётся доступным.
  const savedId = 'saved-lesson'
  await locked(dir, () => createLesson(dir, {
    schemaVersion: 2, id: savedId, topic: 'Сохранённая', goal: 'Сохранено', probes: [], approved: true,
    nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: true }], saved: { added: 1 }, recap: 'Готово',
  }, { sessionId: 's2', makeDefault: false }))
  assert.equal((await loadLessonForSession(dir, 's2')).id, savedId)
  await h.call('s2', 'learn_start', { topic: 'Новая', goal: 'Новая цель' })
  list = await h.list('s2')
  assert.equal(list.lessons.length, 4)
  assert.equal(list.current, list.lessons.find(item => item.topic === 'Новая').id)
  assert.equal((await loadLesson(dir, savedId)).topic, 'Сохранённая')
  assert.equal((await loadLesson(dir, savedId)).recap, 'Готово')
  assert.equal((await h.list('s3')).current, first.id, 'default lesson is not changed by session creation')
})

test('learn_probe on legacy data migrates once, keeps old fields and writes into the session lesson', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  await mkdir(dir, { recursive: true })
  const legacy = {
    schemaVersion: 2, id: 'legacy-lesson', topic: 'Старая тема', goal: 'Старая цель',
    probes: [{ skill: 'Старая предпосылка', result: 'верно', confidence: 75 }],
    approved: true, nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: false, predicted: true, debt: 1, needGoal: true }],
    recap: 'Старый пересказ', saved: null,
  }
  await writeFile(join(dir, 'lesson.json'), JSON.stringify(legacy, null, 2))
  await writeFile(join(dir, 'practice.jsonl'), `${JSON.stringify({ attempt: 'old', targets: ['p1'], solved: true, at: '2026-01-01T00:00:00.000Z' })}\n`)
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  let asked = 0
  const h = harness(cwd, questions => {
    asked++
    return questions.map(question => {
      if (question.id === 'learn:answer:0') return { id: question.id, selected: ['A'] }
      if (question.id === 'learn:confidence:0') return { id: question.id, selected: [], custom: '75' }
      if (question.id === 'learn:thoughts') return { id: question.id, selected: [], custom: 'Мысль' }
      throw new Error(`Неожиданный вопрос ${question.id}`)
    })
  })

  // Чтение legacy не мигрирует.
  assert.match((await h.call('s1', 'learn_start')).text, /Старая тема/)
  assert.deepEqual(await h.list('s1'), {
    current: 'legacy-lesson',
    lessons: [{ id: 'legacy-lesson', topic: 'Старая тема', goal: 'Старая цель', saved: false, approved: true, nodesDone: 0, nodesTotal: 1 }],
  })
  assert.equal(asked, 0)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal(await exists(join(dir, 'lessons')), false)
  assert.equal(await exists(join(dir, 'backups')), false)

  // Первое изменяющее действие — миграция и запись в урок сессии.
  const probed = await h.call('s1', 'learn_probe', { questions: [{
    skill: 'Новая предпосылка', question: 'Вопрос?', correct: 'A', wrong: ['B', 'C'], explanation: 'Пояснение',
  }] })
  assert.equal(asked, 1)
  assert.match(probed.text, /Новая предпосылка/)
  const index = JSON.parse(await readFile(join(dir, 'lessons', 'index.json'), 'utf8'))
  assert.equal(index.defaultLessonId, 'legacy-lesson')
  assert.equal(index.lessons.length, 1)
  assert.equal(await exists(join(dir, 'lesson.json')), false)
  assert.equal(await exists(join(dir, '.migration-v0.4.0')), false)
  assert.equal(await exists(join(dir, '.lock')), false)
  const backupNames = await readdir(join(dir, 'backups'))
  assert.equal(backupNames.length, 1)
  const migrated = await loadLesson(dir, 'legacy-lesson')
  assert.equal(migrated.topic, 'Старая тема')
  assert.deepEqual(migrated.nodes, legacy.nodes)
  assert.equal(migrated.recap, 'Старый пересказ')
  assert.equal(migrated.probes.length, 2)
  assert.deepEqual(migrated.probes[0], legacy.probes[0])
  assert.equal(migrated.probes[1].skill, 'Новая предпосылка')
  assert.deepEqual(await readLines(dir, 'practice.jsonl'), [
    { attempt: 'old', targets: ['p1'], solved: true, at: '2026-01-01T00:00:00.000Z' },
  ])
})

test('learn_start migration errors are reported without overwriting legacy data', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  await mkdir(join(dir, 'lessons'), { recursive: true })
  const legacy = { schemaVersion: 2, id: 'legacy-lesson', topic: 'Тема', goal: 'Цель', probes: [], approved: false, nodes: [] }
  await writeFile(join(dir, 'lesson.json'), JSON.stringify(legacy, null, 2))
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  const h = harness(cwd)
  await assert.rejects(h.call('s1', 'learn_start', { topic: 'Новая', goal: 'Цель', restart: true }), /Обнаружены старый learning\/lesson\.json и папка learning\/lessons/)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), false)
  assert.equal(await exists(join(dir, 'backups')), false)

  const corruptCwd = await newTemp(t)
  const corruptDir = join(corruptCwd, 'learning')
  await mkdir(corruptDir, { recursive: true })
  await writeFile(join(corruptDir, 'lesson.json'), '{ сломанный')
  const h2 = harness(corruptCwd)
  await assert.rejects(h2.call('s1', 'learn_start', { topic: 'Новая', goal: 'Цель' }), /повреждён/)
  assert.equal(await readFile(join(corruptDir, 'lesson.json'), 'utf8'), '{ сломанный')
  assert.equal(await exists(join(corruptDir, 'lessons')), false)
})

test('migrateLegacyLocked is safe inside store.locked and does not take the lock again', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'lesson.json'), JSON.stringify({
    schemaVersion: 2, id: 'legacy-lock', topic: 'Тема', goal: 'Цель', probes: [], approved: true, nodes: [],
  }))
  const result = await locked(dir, () => migrateLegacyLocked(dir))
  assert.equal(result.status, 'migrated')
  assert.equal((await loadLesson(dir)).id, 'legacy-lock')
  assert.equal(await exists(join(dir, '.lock')), false)
})

test('two sessions creating lessons concurrently keep both in the index', async t => {
  const cwd = await newTemp(t)
  const h = harness(cwd)
  await Promise.all([
    h.call('s1', 'learn_start', { topic: 'Тема 1', goal: 'Цель 1', restart: true }),
    h.call('s2', 'learn_start', { topic: 'Тема 2', goal: 'Цель 2', restart: true }),
  ])
  const list = await h.list('s1')
  assert.equal(list.lessons.length, 2)
  const id1 = list.lessons.find(item => item.topic === 'Тема 1').id
  const id2 = list.lessons.find(item => item.topic === 'Тема 2').id
  assert.equal((await h.list('s1')).current, id1)
  assert.equal((await h.list('s2')).current, id2)
  const defaultSession = await h.list('s3')
  assert.ok([id1, id2].includes(defaultSession.current), 'default is one of the concurrently created lessons')
  const index = JSON.parse(await readFile(join(cwd, 'learning', 'lessons', 'index.json'), 'utf8'))
  assert.equal(index.defaultLessonId, defaultSession.current)
})

test('practice and attempts record the current lesson while old records remain readable', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  const h = harness(cwd, questions => questions.map(question => {
    if (question.id === 'learn:answer') return { id: question.id, selected: [], custom: '1/2' }
    return { id: question.id, selected: [], custom: '75' }
  }))
  await h.call('s1', 'learn_start', { topic: 'Дроби', goal: 'Складывать дроби' })
  const lessonId = (await h.list('s1')).current
  const saved = await locked(dir, () => addToGraph(dir, [
    { id: 'a', text: 'Нужен общий знаменатель.', source: { lesson: lessonId, node: 'n1' } },
  ], []))
  await writeFile(join(dir, 'attempts.jsonl'), `${JSON.stringify({ attempt: 'old-attempt', problem: 'Старое', hint: false, answered: true, confidence: 50, at: '2026-01-01T00:00:00.000Z' })}\n`)
  await writeFile(join(dir, 'practice.jsonl'), `${JSON.stringify({ attempt: 'old-attempt', targets: [saved.saved.a], solved: false, at: '2026-01-02T00:00:00.000Z' })}\n`)

  const problem = await h.call('s1', 'learn_problem', { problem: 'Сложите 1/3 и 1/6' })
  const attempt = /attempt: ([\w-]+)/.exec(problem.text)[1]
  const attempts = await readLines(dir, 'attempts.jsonl')
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].attempt, 'old-attempt')
  assert.equal('lesson' in attempts[0], false)
  assert.equal(attempts[1].attempt, attempt)
  assert.equal(attempts[1].lesson, lessonId)

  await h.call('s1', 'learn_start', { topic: 'Другая тема', goal: 'Другая цель', restart: true })
  const otherLessonId = (await h.list('s1')).current
  assert.notEqual(otherLessonId, lessonId)
  await h.call('s1', 'learn_grade', { attempt, targets: [saved.saved.a], cue: 'Общий знаменатель', solved: true })
  const practice = await readLines(dir, 'practice.jsonl')
  assert.equal(practice.length, 2)
  assert.equal(practice[0].attempt, 'old-attempt')
  assert.equal('lesson' in practice[0], false)
  assert.equal(practice[1].attempt, attempt)
  assert.equal(practice[1].lesson, lessonId)
  assert.equal(practice[1].lesson, attempts[1].lesson, 'practice keeps the lesson of its attempt')
  assert.equal(practice[1].solved, true)
})

test('two sessions mutate only their own lessons in the same folder', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  const h = harness(cwd)
  await h.call('s1', 'learn_start', { topic: 'Тема 1', goal: 'Цель 1' })
  await h.call('s2', 'learn_start', { topic: 'Тема 2', goal: 'Цель 2', restart: true })
  const id1 = (await h.list('s1')).current
  const id2 = (await h.list('s2')).current
  assert.notEqual(id1, id2)
  const question = skill => ({ questions: [{
    skill, question: 'Вопрос?', correct: 'A', wrong: ['B', 'C'], explanation: 'Пояснение',
  }] })
  await h.call('s1', 'learn_probe', question('Идея сессии 1'))
  await h.call('s2', 'learn_probe', question('Идея сессии 2'))
  assert.deepEqual((await loadLesson(dir, id1)).probes.map(item => item.skill), ['Идея сессии 1'])
  assert.deepEqual((await loadLesson(dir, id2)).probes.map(item => item.skill), ['Идея сессии 2'])
  assert.match((await h.call('s1', 'learn_start')).text, /Тема 1/)
  assert.match((await h.call('s2', 'learn_start')).text, /Тема 2/)
})

test('learn_lessons without select does not create files or migrate legacy data', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  await mkdir(dir, { recursive: true })
  const legacy = { schemaVersion: 2, id: 'legacy-id', topic: 'Тема', goal: 'Цель', probes: [], approved: false, nodes: [] }
  await writeFile(join(dir, 'lesson.json'), JSON.stringify(legacy, null, 2))
  const filesBefore = await readdir(dir)
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  const h = harness(cwd)
  const list = await h.list('s1')
  assert.equal(list.current, 'legacy-id')
  assert.equal(list.lessons.length, 1)
  assert.deepEqual(await readdir(dir), filesBefore)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal(await exists(join(dir, 'lessons')), false)
  assert.equal(await exists(join(dir, 'backups')), false)
})

test('learn_lessons select requires a session and the prompt mentions the lesson list', async t => {
  const cwd = await newTemp(t)
  const h = harness(cwd, undefined)
  await assert.rejects(
    h.tools.get('learn_lessons').execute({ select: 'lesson-a' }, { callId: 'c', agent: { session: { header: { cwd } } } }),
    /идентификатор.*сессии|сессии.*идентификатор/i,
  )
  const preset = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(preset, /learn_lessons/)
  assert.match(h.tools.get('learn_lessons').description, /id.*списк|не придумывай/i)
  assert.match(h.tools.get('learn_start').description, /learn_lessons/)
})

test('learn_lessons select on an empty folder reports a missing lesson without creating files', async t => {
  const cwd = await newTemp(t)
  const h = harness(cwd)
  await assert.rejects(h.call('s1', 'learn_lessons', { select: 'lesson-a' }), /Урок lesson-a не найден/)
  const dir = join(cwd, 'learning')
  assert.equal(await exists(join(dir, 'lessons')), false)
  assert.equal(await exists(join(dir, 'backups')), false)
  assert.equal(await exists(join(dir, 'lesson.json')), false)
})

test('learn_lessons list reports archive-only legacy data instead of an empty list', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  await mkdir(join(dir, 'archive'), { recursive: true })
  await writeFile(join(dir, 'archive', 'old.json'), JSON.stringify({
    schemaVersion: 2, id: 'old-lesson', topic: 'Старое', goal: 'Цель', probes: [], approved: false, nodes: [],
  }))
  const h = harness(cwd)
  await assert.rejects(h.list('s1'), /archive.*без learning\/lesson\.json/)
  assert.equal(await exists(join(dir, 'lessons')), false)
  assert.equal(await exists(join(dir, 'backups')), false)
})

test('a legacy fallback id can be selected and is replaced by the migrated UUID', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'lesson.json'), JSON.stringify({
    schemaVersion: 2, topic: 'Без id', goal: 'Цель', probes: [], approved: false, nodes: [],
  }))
  const h = harness(cwd)
  const before = await h.list('s1')
  assert.equal(before.current, 'legacy')
  assert.equal(before.lessons[0].id, 'legacy')
  const selected = JSON.parse((await h.call('s1', 'learn_lessons', { select: 'legacy' })).text)
  assert.match(selected.selected, /^[0-9a-f-]{36}$/)
  assert.equal(selected.current, selected.selected)
  assert.equal(await exists(join(dir, 'lesson.json')), false)
  assert.equal(JSON.parse(await readFile(join(dir, 'lessons', 'index.json'), 'utf8')).defaultLessonId, selected.selected)
})

test('learn_graph on legacy data does not migrate or remove the root lesson', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'lesson.json'), JSON.stringify({
    schemaVersion: 2, id: 'legacy-graph', topic: 'Тема', goal: 'Цель', probes: [], approved: true, nodes: [],
  }))
  await writeFile(join(dir, 'propositions.jsonl'), `${JSON.stringify({ id: 'p1', text: 'Идея' })}\n`)
  await writeFile(join(dir, 'chains.jsonl'), '')
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  const h = harness(cwd)
  const graph = JSON.parse((await h.call('s1', 'learn_graph')).text)
  assert.equal(graph.total, 1)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal(await exists(join(dir, 'lessons')), false)
  assert.equal(await exists(join(dir, 'backups')), false)
})

test('tools recover an interrupted migration and a missing index before reading', async t => {
  // Прерванная миграция: root + index + backup остались после сбоя.
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'lesson.json'), JSON.stringify({
    schemaVersion: 2, id: 'legacy-interrupted', topic: 'Тема', goal: 'Цель', probes: [], approved: true, nodes: [],
  }))
  await assert.rejects(migrateLegacy(dir, {
    hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
  }), /injected:afterRename/)
  assert.equal(await exists(join(dir, 'lesson.json')), true)
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), true)
  const h = harness(cwd)
  assert.match((await h.call('s1', 'learn_start')).text, /Тема/)
  assert.equal(await exists(join(dir, 'lesson.json')), false)
  assert.equal((await h.list('s1')).current, 'legacy-interrupted')

  // Потерянный индекс: файлы уроков есть, индекса нет.
  const orphanCwd = await newTemp(t)
  const orphanDir = join(orphanCwd, 'learning')
  await locked(orphanDir, () => createLesson(orphanDir, {
    schemaVersion: 2, id: 'lesson-orphan', topic: 'Сирота', goal: 'Цель', probes: [], approved: false, nodes: [],
  }))
  await rm(join(orphanDir, 'lessons', 'index.json'))
  const h2 = harness(orphanCwd)
  await assert.rejects(loadLesson(orphanDir), /Индекс уроков отсутствует/)
  assert.match((await h2.call('s1', 'learn_start')).text, /Сирота/)
  assert.equal(await readFile(join(orphanDir, 'lessons', 'index.json'), 'utf8').then(JSON.parse).then(index => index.defaultLessonId), 'lesson-orphan')

  // learn_probe тоже восстанавливает прерванную миграцию до чтения урока.
  const probeCwd = await newTemp(t)
  const probeDir = join(probeCwd, 'learning')
  await mkdir(probeDir, { recursive: true })
  await writeFile(join(probeDir, 'lesson.json'), JSON.stringify({
    schemaVersion: 2, id: 'legacy-probe', topic: 'Тема', goal: 'Цель', probes: [], approved: true, nodes: [],
  }))
  await assert.rejects(migrateLegacy(probeDir, {
    hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
  }), /injected:afterRename/)
  const h3 = harness(probeCwd)
  await h3.call('s1', 'learn_probe', { questions: [{
    skill: 'Идея', question: 'Вопрос?', correct: 'A', wrong: ['B', 'C'], explanation: 'Пояснение',
  }] })
  assert.equal(await exists(join(probeDir, 'lesson.json')), false)
  assert.equal((await loadLesson(probeDir, 'legacy-probe')).probes.length, 1)
})

test('a corrupt lesson in another session does not block writing the current lesson', async t => {
  const cwd = await newTemp(t)
  const dir = join(cwd, 'learning')
  const h = harness(cwd)
  await h.call('s1', 'learn_start', { topic: 'Тема 1', goal: 'Цель 1' })
  await h.call('s2', 'learn_start', { topic: 'Тема 2', goal: 'Цель 2', restart: true })
  const ids = await h.list('s1')
  const id1 = ids.lessons.find(item => item.topic === 'Тема 1').id
  const id2 = ids.lessons.find(item => item.topic === 'Тема 2').id
  await writeFile(join(dir, 'lessons', id2, 'lesson.json'), '{ сломанный урок')
  await h.call('s1', 'learn_probe', { questions: [{
    skill: 'Идея', question: 'Вопрос?', correct: 'A', wrong: ['B', 'C'], explanation: 'Пояснение',
  }] })
  assert.equal((await loadLesson(dir, id1)).probes.length, 1)
  await assert.rejects(loadLesson(dir, id2), /повреждён|разобрать/)
})
