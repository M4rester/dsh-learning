import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createLesson, listLessons, loadLesson, loadLessonForSession, locked, saveLesson, selectLessonForSession,
} from '../lib/store.js'
import { removeTemp } from '../test-helpers/temp.js'

const lessonA = { schemaVersion: 2, id: 'lesson-a', topic: 'Тема A', goal: 'Цель A', approved: true, nodes: [{ id: 'n1', title: 'Шаг A', needs: [], done: true }] }
const lessonB = { schemaVersion: 2, id: 'lesson-b', topic: 'Тема B', goal: 'Цель B', approved: false, nodes: [] }
const sha256 = async path => createHash('sha256').update(await readFile(path)).digest('hex')

test('legacy lesson is read and listed without creating an index or changing files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-legacy-'))
  t.after(() => removeTemp(dir))
  await mkdir(join(dir, 'archive'))
  await writeFile(join(dir, 'lesson.json'), JSON.stringify({ ...lessonA, id: 'legacy-id' }))
  await writeFile(join(dir, 'archive', 'old.json'), JSON.stringify(lessonB))
  await writeFile(join(dir, 'practice.jsonl'), '{"attempt":"old","targets":["p1"],"solved":true,"at":"2026-01-01T00:00:00Z"}\n')
  await writeFile(join(dir, 'propositions.jsonl'), '{"id":"p1","text":"Идея"}\n')
  const files = ['lesson.json', 'archive/old.json', 'practice.jsonl', 'propositions.jsonl']
  const snapshot = async () => Promise.all(files.map(async file => {
    const info = await stat(join(dir, file))
    return { file, hash: await sha256(join(dir, file)), size: info.size, mtimeMs: info.mtimeMs }
  }))
  const before = await snapshot()
  const entries = await readdir(dir)
  assert.deepEqual((await listLessons(dir)).map(item => [item.id, item.topic, item.saved, item.approved]), [['legacy-id', 'Тема A', false, true]])
  assert.equal((await loadLesson(dir)).id, 'legacy-id')
  assert.equal((await loadLessonForSession(dir, 'session-1')).id, 'legacy-id')
  assert.deepEqual(await snapshot(), before)
  assert.deepEqual(await readdir(dir), entries)
  await assert.rejects(stat(join(dir, 'lessons')), error => error.code === 'ENOENT')
})

test('new lesson layout: index, per-lesson files, per-session active lesson and save dispatch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-'))
  t.after(() => removeTemp(dir))
  await locked(dir, async () => {
    await createLesson(dir, lessonA)
    await createLesson(dir, { ...lessonB, nodes: [{ id: 'n1', title: 'Шаг B', needs: [], done: false }] }, { makeDefault: false, sessionId: 'session-1', now: '2026-01-01T00:00:00.000Z' })
  })
  assert.deepEqual((await listLessons(dir)).map(item => [item.id, item.topic, item.saved, item.approved, item.nodesDone, item.nodesTotal]), [
    ['lesson-a', 'Тема A', false, true, 1, 1],
    ['lesson-b', 'Тема B', false, false, 0, 1],
  ])
  assert.equal((await loadLesson(dir)).id, 'lesson-a')
  assert.equal((await loadLesson(dir, 'lesson-b')).id, 'lesson-b')
  assert.equal((await loadLesson(dir, 'lesson-a')).nodes[0].id, 'n1')
  assert.equal((await loadLesson(dir, 'lesson-b')).nodes[0].id, 'n1')
  assert.equal((await loadLessonForSession(dir, 'session-1')).id, 'lesson-b')
  assert.equal((await loadLessonForSession(dir, 'other')).id, 'lesson-a')
  assert.equal((await loadLessonForSession(dir, 'session-1', 'lesson-a')).id, 'lesson-a')
  const index = JSON.parse(await readFile(join(dir, 'lessons', 'index.json'), 'utf8'))
  assert.equal(index.schemaVersion, 1)
  assert.equal(index.defaultLessonId, 'lesson-a')
  assert.equal(index.sessions['session-1'].lessonId, 'lesson-b')
  assert.equal(JSON.parse(await readFile(join(dir, 'lessons', 'lesson-b', 'lesson.json'), 'utf8')).id, 'lesson-b')
  await assert.rejects(readFile(join(dir, 'lesson.json'), 'utf8'), error => error.code === 'ENOENT')

  await locked(dir, async () => {
    await saveLesson(dir, { ...lessonB, topic: 'Тема B2' })
    await selectLessonForSession(dir, 'session-2', 'lesson-b')
  })
  assert.equal((await loadLesson(dir, 'lesson-b')).topic, 'Тема B2')
  assert.equal((await loadLessonForSession(dir, 'session-2')).id, 'lesson-b')
  assert.equal((await loadLessonForSession(dir, 'session-1')).id, 'lesson-b')
  await locked(dir, async () => selectLessonForSession(dir, 'session-2', 'lesson-b'))
  const after = JSON.parse(await readFile(join(dir, 'lessons', 'index.json'), 'utf8'))
  assert.equal(after.lessons.length, 2, 'repeated selection must not duplicate index records')
  assert.deepEqual(Object.keys(after.sessions), ['session-1', 'session-2'])
  await assert.rejects(locked(dir, async () => selectLessonForSession(dir, 'session-1', 'missing')), /нет урока|не найден/i)
  await assert.rejects(locked(dir, async () => selectLessonForSession(dir, 'session-1', '../outside')), /id урока|не найден/i)
  await assert.rejects(locked(dir, async () => selectLessonForSession(dir, '__proto__', 'lesson-a')), /сессия|не найден/i)
  await assert.rejects(locked(dir, async () => createLesson(dir, lessonA)), /уже существует/i)
  await assert.rejects(locked(dir, async () => createLesson(dir, { ...lessonB, id: 'Lesson-Upper' })), /Недопустимый id/i)
  await assert.rejects(locked(dir, async () => createLesson(dir, { ...lessonB, id: 'lesson-v1', schemaVersion: 1 })), /schemaVersion/i)
  await assert.rejects(locked(dir, () => createLesson(dir, { ...lessonB, id: 'lesson-empty-session' }, { sessionId: '' })), /сессия/i)
  await assert.rejects(loadLesson(dir, ''), /Недопустимый id/)
})

test('two lessons with the same topic are allowed and selection keeps one session key', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-topic-'))
  t.after(() => removeTemp(dir))
  await locked(dir, async () => {
    await createLesson(dir, { ...lessonA, id: 'lesson-a', topic: 'Одна тема' })
    await createLesson(dir, { ...lessonB, id: 'lesson-b', topic: 'Одна тема' }, { makeDefault: false })
    await selectLessonForSession(dir, 'session-1', 'lesson-b')
    await selectLessonForSession(dir, 'session-1', 'lesson-a')
    await selectLessonForSession(dir, 'session-1', 'lesson-a')
  })
  assert.deepEqual((await listLessons(dir)).map(item => item.topic), ['Одна тема', 'Одна тема'])
  const index = JSON.parse(await readFile(join(dir, 'lessons', 'index.json'), 'utf8'))
  assert.equal(index.lessons.length, 2)
  assert.deepEqual(Object.keys(index.sessions), ['session-1'])
  assert.equal(index.sessions['session-1'].lessonId, 'lesson-a')
})

test('new writes set schemaVersion 2 and loading does not apply legacy conversion to them', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-schema-'))
  t.after(() => removeTemp(dir))
  const created = await locked(dir, () => createLesson(dir, { id: 'lesson-no-version', topic: 'Без версии', nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: true }] }))
  assert.equal(created.schemaVersion, 2)
  const stored = JSON.parse(await readFile(join(dir, 'lessons', 'lesson-no-version', 'lesson.json'), 'utf8'))
  assert.equal(stored.schemaVersion, 2)
  const loaded = await loadLesson(dir, 'lesson-no-version')
  assert.equal(loaded.nodes[0].done, true)
  assert.equal(loaded.recap, undefined)
  await locked(dir, () => saveLesson(dir, { id: 'lesson-no-version', topic: 'Без версии', nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: true }] }))
  assert.equal(JSON.parse(await readFile(join(dir, 'lessons', 'lesson-no-version', 'lesson.json'), 'utf8')).schemaVersion, 2)
})

test('saveLesson keeps the legacy path while there is no index, and createLesson refuses legacy data', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-mixed-'))
  t.after(() => removeTemp(dir))
  await saveLesson(dir, lessonA)
  assert.equal((await loadLesson(dir)).id, 'lesson-a')
  await assert.rejects(stat(join(dir, 'lessons')), error => error.code === 'ENOENT')
  await assert.rejects(locked(dir, async () => createLesson(dir, { ...lessonB, id: 'lesson-b' })), /мигр/i)
  assert.equal(await listLessons(dir).then(items => items[0].id), 'lesson-a')
})

test('orphan lesson files without an index fail closed instead of being overwritten', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-orphan-'))
  t.after(() => removeTemp(dir))
  await locked(dir, () => createLesson(dir, { ...lessonA, topic: 'Старая тема' }))
  const lessonFile = join(dir, 'lessons', 'lesson-a', 'lesson.json')
  const before = await readFile(lessonFile, 'utf8')
  await rm(join(dir, 'lessons', 'index.json'))
  await assert.rejects(loadLesson(dir), error => error.code === 'LEARNING_LAYOUT_ORPHANS' && /Индекс уроков отсутствует/.test(error.message))
  await assert.rejects(loadLesson(dir), /Индекс уроков отсутствует/)
  await assert.rejects(listLessons(dir), /Индекс уроков отсутствует/)
  await assert.rejects(locked(dir, () => createLesson(dir, { ...lessonA, topic: 'Новая тема' })), /Индекс уроков отсутствует/)
  await assert.rejects(locked(dir, () => saveLesson(dir, { ...lessonA, topic: 'Новая тема' })), /Индекс уроков отсутствует/)
  assert.equal(await readFile(lessonFile, 'utf8'), before)
})

test('mixed legacy root and lessons index fail closed without overwriting either side', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-conflict-'))
  t.after(() => removeTemp(dir))
  await locked(dir, () => createLesson(dir, { ...lessonA, topic: 'Новая тема' }))
  const root = JSON.stringify({ ...lessonB, id: 'legacy-root', topic: 'Старая тема' })
  await writeFile(join(dir, 'lesson.json'), root)
  const indexBefore = await readFile(join(dir, 'lessons', 'index.json'), 'utf8')
  const newBefore = await readFile(join(dir, 'lessons', 'lesson-a', 'lesson.json'), 'utf8')
  await assert.rejects(loadLesson(dir), error => error.code === 'LEARNING_LAYOUT_MIXED' && /одновременно/.test(error.message))
  await assert.rejects(loadLesson(dir), /одновременно/)
  await assert.rejects(listLessons(dir), /одновременно/)
  await assert.rejects(locked(dir, () => saveLesson(dir, { ...lessonA, topic: 'Ещё тема' })), /одновременно/)
  await assert.rejects(locked(dir, () => createLesson(dir, { ...lessonB, id: 'lesson-b' })), /одновременно/)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), root)
  assert.equal(await readFile(join(dir, 'lessons', 'index.json'), 'utf8'), indexBefore)
  assert.equal(await readFile(join(dir, 'lessons', 'lesson-a', 'lesson.json'), 'utf8'), newBefore)
})

test('corrupt lesson and index files produce Russian errors without being rewritten', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-corrupt-'))
  t.after(() => removeTemp(dir))
  await writeFile(join(dir, 'lesson.json'), '{ broken')
  await assert.rejects(loadLesson(dir), /повреждён/)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), '{ broken')
  await rm(join(dir, 'lesson.json'))
  await mkdir(join(dir, 'lessons'))
  await writeFile(join(dir, 'lessons', 'index.json'), JSON.stringify({ schemaVersion: 1, lessons: [{ id: 'lesson-a' }], defaultLessonId: 'missing' }))
  await assert.rejects(listLessons(dir), /index\.json/)
  assert.equal(await readFile(join(dir, 'lessons', 'index.json'), 'utf8').then(text => JSON.parse(text).defaultLessonId), 'missing')
  await writeFile(join(dir, 'lessons', 'index.json'), JSON.stringify({ schemaVersion: 1, lessons: [{ id: 'lesson-a' }], defaultLessonId: 'lesson-a' }))
  await mkdir(join(dir, 'lessons', 'lesson-a'))
  await writeFile(join(dir, 'lessons', 'lesson-a', 'lesson.json'), '42')
  await assert.rejects(loadLesson(dir), /не объект урока|JSON-объект/)
  assert.equal(await readFile(join(dir, 'lessons', 'lesson-a', 'lesson.json'), 'utf8'), '42')
})

test('a lesson file missing from an existing index fails closed and is not overwritten', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-unindexed-'))
  t.after(() => removeTemp(dir))
  await locked(dir, () => createLesson(dir, lessonA))
  const strayDir = join(dir, 'lessons', 'lesson-stray')
  await mkdir(strayDir)
  await writeFile(join(strayDir, 'lesson.json'), JSON.stringify({ ...lessonB, id: 'lesson-stray', topic: 'Не в индексе' }))
  const before = await readFile(join(strayDir, 'lesson.json'), 'utf8')
  await assert.rejects(loadLesson(dir), error => error.code === 'LEARNING_LAYOUT_UNINDEXED' && /отсутствующие в индексе/.test(error.message))
  await assert.rejects(loadLesson(dir), /отсутствующие в индексе/)
  await assert.rejects(listLessons(dir), /отсутствующие в индексе/)
  await assert.rejects(locked(dir, () => createLesson(dir, { ...lessonB, id: 'lesson-stray', topic: 'Перезапись' })), /отсутствующие в индексе/)
  await assert.rejects(locked(dir, () => saveLesson(dir, { ...lessonB, id: 'lesson-stray', topic: 'Перезапись' })), /отсутствующие в индексе/)
  assert.equal(await readFile(join(strayDir, 'lesson.json'), 'utf8'), before)
})

test('structurally invalid lesson.json is rejected with a Russian error', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-shape-'))
  t.after(() => removeTemp(dir))
  await locked(dir, () => createLesson(dir, lessonA))
  const file = join(dir, 'lessons', 'lesson-a', 'lesson.json')
  const broken = JSON.stringify({ schemaVersion: 2, nodes: 5 })
  await writeFile(file, broken)
  await assert.rejects(loadLesson(dir), /nodes должен быть массивом/)
  await assert.rejects(listLessons(dir), /nodes должен быть массивом/)
  assert.equal(await readFile(file, 'utf8'), broken)
})

test('legacy layout validates an explicit lessonId instead of ignoring it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-legacy-id-'))
  t.after(() => removeTemp(dir))
  await writeFile(join(dir, 'lesson.json'), JSON.stringify({ ...lessonA, id: 'legacy-id' }))
  assert.equal((await loadLesson(dir, 'legacy-id')).id, 'legacy-id')
  await assert.rejects(loadLesson(dir, ''), /Недопустимый id/)
  await assert.rejects(loadLesson(dir, '../outside'), /Недопустимый id/)
  await assert.rejects(loadLesson(dir, 'missing'), /не найден/i)
  await assert.rejects(loadLessonForSession(dir, 'session-1', 'missing'), /не найден/i)
})

test('a path containing Cyrillic works for the new layout', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-lessons-cyr-'))
  t.after(() => removeTemp(root))
  const dir = join(root, 'обучение')
  await locked(dir, () => createLesson(dir, lessonA))
  assert.equal((await loadLesson(dir)).topic, 'Тема A')
})

test('createLesson and saveLesson reject non-object values with Russian errors', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-lessons-not-object-'))
  t.after(() => removeTemp(dir))
  for (const value of [null, 42, 'abc', []]) {
    await assert.rejects(locked(dir, () => createLesson(dir, value)), /JSON-объектом/)
    await assert.rejects(locked(dir, () => saveLesson(dir, value)), /JSON-объектом/)
  }
  await assert.rejects(locked(dir, () => createLesson(dir, { ...lessonA, id: 'lesson-bad-nodes', nodes: 5 })), /nodes должен быть массивом/)
})
