import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLesson, loadLesson, loadLessonForSession, listLessons, readLines, reviewSchedule, saveLesson } from '../lib/store.js'
import { orphanedLessonIds, readIndex } from '../lib/lessons.js'
import { migrateLegacy, repairLessonIndex } from '../lib/migration.js'
import { removeTemp } from '../test-helpers/temp.js'

const ACTIVE_ID = '11111111-1111-4111-8111-111111111111'
const ARCHIVE1_ID = '22222222-2222-4222-8222-222222222222'
const ARCHIVE2_ID = '33333333-3333-4333-8333-333333333333'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const activeLesson = {
  schemaVersion: 2,
  id: ACTIVE_ID,
  topic: 'Дроби',
  goal: 'Складывать дроби',
  probes: [
    { skill: 'Общий знаменатель', result: 'верно', confidence: 75 },
    { skill: 'Числитель', result: 'НЕВЕРНО, выбрано: Сумма', confidence: 50, note: 'уверенная ошибка' },
  ],
  approved: true,
  nodes: [
    { id: 'n1', title: 'Общий знаменатель', needs: [], done: true, predicted: true, debt: 0, needGoal: false,
      needsReexplain: false, asked: ['что такое знаменатель'], reexplained: [], goalVerified: true, pending: null },
    { id: 'n2', title: 'Сложение числителей', needs: ['n1'], done: false, predicted: false, debt: 2, needGoal: true,
      needsReexplain: true, asked: ['как сложить'], reexplained: ['другое объяснение'], goalVerified: false,
      pending: { args: { question: 'вопрос' }, answer: 'свободный ответ', confidence: 75 } },
  ],
  recap: 'Я объясняю дроби своими словами.',
  saved: null,
  createdAt: '2026-01-01T00:00:00.000Z',
}

const archiveLesson1 = {
  schemaVersion: 2, id: ARCHIVE1_ID, topic: 'Проценты', goal: 'Считать проценты', probes: [],
  approved: true, nodes: [{ id: 'n1', title: 'Процент', needs: [], done: true, debt: 0, needGoal: false }],
  recap: 'Проценты — сотая доля.', saved: { added: 1 },
}

const archiveLesson2 = {
  schemaVersion: 2, id: ARCHIVE2_ID, topic: 'Площадь', goal: 'Считать площадь', probes: [],
  approved: false, nodes: [{ id: 'n1', title: 'Площадь', needs: [], done: false, debt: 1, needGoal: true }],
  recap: null, saved: null,
}

const sha256 = async (path) => createHash('sha256').update(await readFile(path)).digest('hex')
const exists = async (path) => {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

const transientSnapshotEntry = (name) => /\.tmp$/i.test(name) || /^\.lesson\.json\.migrating-/i.test(name)

async function walk(root, prefix = '') {
  const out = {}
  let entries
  try {
    entries = await readdir(join(root, prefix), { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return out
    throw error
  }
  for (const entry of entries) {
    // writeAtomic и захват корня создают короткоживущие файлы; на Windows запись каталога
    // может ещё несколько миллисекунд отдавать их после rename/unlink.
    if (transientSnapshotEntry(entry.name)) continue
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(out, await walk(root, rel))
    else out[rel] = await sha256(join(root, rel))
  }
  return out
}

async function writeFixture(dir, { active = activeLesson, archives = [[ 'old-1.json', archiveLesson1 ], [ 'old-2.json', archiveLesson2 ]] } = {}) {
  await mkdir(join(dir, 'archive'), { recursive: true })
  if (active !== null) await writeFile(join(dir, 'lesson.json'), typeof active === 'string' ? active : JSON.stringify(active, null, 2))
  for (const [name, value] of archives) {
    await writeFile(join(dir, 'archive', name), typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  }
  await writeFile(join(dir, 'propositions.jsonl'), [
    JSON.stringify({ id: 'p1', text: 'Для сложения дробей нужен общий знаменатель.', source: { lesson: ACTIVE_ID, node: 'n1' } }),
    JSON.stringify({ id: 'p2', text: 'Процент — сотая доля.' }),
    '',
  ].join('\n'))
  await writeFile(join(dir, 'chains.jsonl'), `${JSON.stringify({ premises: ['p1'], conclusion: 'p2' })}\n`)
  await writeFile(join(dir, 'sources.jsonl'), [
    JSON.stringify({ lesson: ACTIVE_ID, node: 'n1', proposition: 'p1' }),
    '',
  ].join('\n'))
  await writeFile(join(dir, 'practice.jsonl'), [
    JSON.stringify({ attempt: 'a1', targets: ['p1'], solved: true, at: '2026-01-02T00:00:00.000Z', hints: 0, confidence: 75 }),
    JSON.stringify({ attempt: 'a2', targets: ['p1', 'p2'], solved: false, at: '2026-01-03T00:00:00.000Z', hints: 1, confidence: 50 }),
    '',
  ].join('\n'))
  await writeFile(join(dir, 'attempts.jsonl'), [
    JSON.stringify({ attempt: 'a1', problem: 'Сложите 1/2 и 1/3', hint: false, answered: true, confidence: 75, at: '2026-01-02T00:00:00.000Z' }),
    '',
  ].join('\n'))
  await writeFile(join(dir, 'graph.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')
  await writeFile(join(dir, 'graph.md'), '# Граф знаний\n')
}

async function legacySnapshot(dir) {
  const all = await walk(dir)
  return Object.fromEntries(Object.entries(all).filter(([path]) => !path.startsWith('backups/')
    && !path.startsWith('lessons/') && !path.startsWith('.migration-v0.4.0/')))
}

async function newTemp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-migration-'))
  t.after(() => removeTemp(dir))
  return dir
}

/** Полный обход без фильтра: нужен, чтобы доказать отсутствие временных файлов после миграции. */
async function retainedTransientArtifacts(root, prefix = '') {
  const found = []
  const entries = await readdir(join(root, prefix), { withFileTypes: true })
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (transientSnapshotEntry(entry.name)) found.push(rel)
    if (entry.isDirectory()) found.push(...await retainedTransientArtifacts(root, rel))
  }
  return found.sort()
}

test('file snapshot ignores transient atomic-write artifacts', async t => {
  const dir = await newTemp(t)
  await writeFile(join(dir, 'index.json'), '{}')
  await writeFile(join(dir, 'index.json.tmp'), 'temporary write')
  await writeFile(join(dir, '.lesson.json.migrating-test'), 'temporary capture')
  assert.deepEqual(Object.keys(await walk(dir)), ['index.json'])
})

test('transient artifact scanner finds leftovers that walk ignores', async t => {
  const dir = await newTemp(t)
  await mkdir(join(dir, 'nested'))
  await writeFile(join(dir, 'lesson.json.tmp'), '{}')
  await writeFile(join(dir, '.lesson.json.migrating-probe'), '{}')
  await writeFile(join(dir, 'nested', 'index.json.tmp'), '{}')
  assert.deepEqual(await retainedTransientArtifacts(dir), [
    '.lesson.json.migrating-probe', 'lesson.json.tmp', 'nested/index.json.tmp',
  ])
  assert.deepEqual(await walk(dir), {}, 'the snapshot filter itself does not expose these files')
})

test('successful migration leaves no transient temp or captured-root files', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  const result = await migrateLegacy(dir, { now: new Date('2026-12-30T12:00:00.000Z') })
  assert.equal(result.status, 'migrated')
  assert.deepEqual(await retainedTransientArtifacts(dir), [])
})

test('migration recovered after failure leaves no transient temp or captured-root files', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await assert.rejects(migrateLegacy(dir, {
    hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
  }), /injected:afterRename/)
  const completed = await migrateLegacy(dir)
  assert.equal(completed.status, 'completed')
  assert.deepEqual(await retainedTransientArtifacts(dir), [])
})

test('legacy 0.3.0 copy migrates into lessons with backup, manifest and untouched journals', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  const before = await legacySnapshot(dir)
  const practiceBefore = await readLines(dir, 'practice.jsonl')

  const result = await migrateLegacy(dir, { now: new Date('2026-12-30T12:00:00.000Z') })
  assert.equal(result.status, 'migrated')
  assert.equal(result.activeLessonId, ACTIVE_ID)
  assert.equal(result.removedRoot, true)
  assert.deepEqual(result.brokenArchives, [])

  const index = await readIndex(dir)
  assert.equal(index.schemaVersion, 1)
  assert.equal(index.defaultLessonId, ACTIVE_ID)
  assert.deepEqual(index.lessons.map(item => item.id), [ACTIVE_ID, ARCHIVE1_ID, ARCHIVE2_ID])
  assert.equal(index.migratedFrom.layout, '0.3.0')
  assert.equal(index.migratedFrom.activeLessonId, ACTIVE_ID)
  assert.equal(index.migratedFrom.sourceSha256, before['lesson.json'])
  assert.equal(index.migratedFrom.backup, result.backup)

  assert.deepEqual(JSON.parse(await readFile(join(dir, 'lessons', ACTIVE_ID, 'lesson.json'), 'utf8')), activeLesson)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'lessons', ARCHIVE1_ID, 'lesson.json'), 'utf8')), archiveLesson1)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'lessons', ARCHIVE2_ID, 'lesson.json'), 'utf8')), archiveLesson2)
  assert.equal((await loadLesson(dir)).topic, 'Дроби')
  assert.equal((await loadLesson(dir, ARCHIVE1_ID)).topic, 'Проценты')
  assert.equal((await loadLessonForSession(dir, 'session-1')).id, ACTIVE_ID)
  assert.deepEqual((await listLessons(dir)).map(item => item.id), [ACTIVE_ID, ARCHIVE1_ID, ARCHIVE2_ID])

  await assert.rejects(stat(join(dir, 'lesson.json')), error => error.code === 'ENOENT')
  assert.equal(await exists(join(dir, 'archive', 'old-1.json')), true)
  assert.equal(await exists(join(dir, 'archive', 'old-2.json')), true)
  const after = await legacySnapshot(dir)
  assert.deepEqual(after, Object.fromEntries(Object.entries(before).filter(([path]) => path !== 'lesson.json')))
  assert.deepEqual(await readLines(dir, 'practice.jsonl'), practiceBefore)
  assert.deepEqual(reviewSchedule(await readLines(dir, 'practice.jsonl')), reviewSchedule(practiceBefore))

  const backupDir = join(dir, result.backup)
  const manifest = JSON.parse(await readFile(join(backupDir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(manifest.kind, 'migration')
  assert.equal(manifest.sourceSha256, before['lesson.json'])
  assert.equal(manifest.lessons.length, 3)
  assert.deepEqual(manifest.lessons.map(item => item.id), [ACTIVE_ID, ARCHIVE1_ID, ARCHIVE2_ID])
  assert.ok(manifest.files.some(file => file.path === 'lesson.json' && file.sha256 === before['lesson.json']))
  assert.deepEqual(manifest.files.map(file => file.path).sort(), [
    'archive/old-1.json', 'archive/old-2.json', 'attempts.jsonl', 'chains.jsonl', 'graph.md', 'graph.svg',
    'lesson.json', 'practice.jsonl', 'propositions.jsonl', 'sources.jsonl',
  ])
  for (const file of manifest.files) {
    assert.equal(await sha256(join(backupDir, file.path)), file.sha256, file.path)
  }
  assert.equal(await sha256(join(backupDir, 'lesson.json')), before['lesson.json'])
  assert.equal(await exists(join(dir, '.migration-v0.4.0')), false)
  assert.equal(await exists(join(dir, '.lock')), false)
  assert.equal(await exists(join(dir, '.lock.reap')), false)
})

test('migration preserves old lesson semantics and adds schemaVersion 2', async t => {
  const dir = await newTemp(t)
  const legacy = {
    id: 'legacy-lesson', topic: 'Старая тема', goal: 'Цель', probes: [{ skill: 'S', result: 'верно' }],
    approved: true, nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: true }], recap: 'Старый пересказ', saved: null,
  }
  await writeFixture(dir, { active: legacy, archives: [] })
  const result = await migrateLegacy(dir)
  assert.equal(result.status, 'migrated')
  const migrated = JSON.parse(await readFile(join(dir, 'lessons', 'legacy-lesson', 'lesson.json'), 'utf8'))
  assert.equal(migrated.schemaVersion, 2)
  assert.equal(migrated.nodes[0].done, false)
  assert.equal(migrated.nodes[0].needGoal, true)
  assert.ok(migrated.nodes[0].debt >= 1)
  assert.equal(migrated.recap, null)
  assert.deepEqual(migrated.probes, legacy.probes)
  assert.equal(migrated.topic, 'Старая тема')
})

test('repeated migration is a no-op and does not create duplicates or new backups', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await migrateLegacy(dir)
  const snapshot = await walk(dir)
  const backupDirs = (await readdir(join(dir, 'backups'))).sort()
  const again = await migrateLegacy(dir)
  assert.equal(again.status, 'already')
  assert.equal(again.removedRoot, false)
  assert.equal(again.backup, null)
  assert.deepEqual(await walk(dir), snapshot)
  assert.deepEqual((await readdir(join(dir, 'backups'))).sort(), backupDirs)
  assert.equal((await readIndex(dir)).lessons.length, 3)
})

test('archive ids are sanitized and collisions get deterministic safe ids without touching archive files', async t => {
  const dir = await newTemp(t)
  const archives = [
    ['same-as-active.json', { ...archiveLesson1, id: ACTIVE_ID }],
    ['bad-id.json', { ...archiveLesson1, id: 'Bad/Id', topic: 'Плохой id' }],
    ['no-id.json', { ...archiveLesson1, id: undefined, topic: 'Без id' }],
  ]
  await writeFixture(dir, { archives })
  const archiveBefore = await walk(join(dir, 'archive'))
  const result = await migrateLegacy(dir)
  assert.equal(result.status, 'migrated')
  const index = await readIndex(dir)
  assert.equal(index.lessons.length, 4)
  const ids = index.lessons.map(item => item.id)
  assert.equal(new Set(ids).size, 4)
  assert.equal(ids[0], ACTIVE_ID)
  for (const id of ids.slice(1)) assert.match(id, UUID)
  assert.deepEqual(await walk(join(dir, 'archive')), archiveBefore)
  for (const id of ids) {
    assert.equal(JSON.parse(await readFile(join(dir, 'lessons', id, 'lesson.json'), 'utf8')).id, id)
  }
  // Небезопасные id не превращаются в пути вне lessons/.
  assert.equal(await exists(join(dir, 'lessons', 'Bad')), false)
  assert.equal(await exists(join(dir, 'Bad')), false)
  const manifest = JSON.parse(await readFile(join(dir, result.backup, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.lessons.map(item => item.source), ['lesson.json', 'archive/bad-id.json', 'archive/no-id.json', 'archive/same-as-active.json'])
  assert.equal(manifest.lessons.find(item => item.source === 'archive/bad-id.json').originalId, 'Bad/Id')
  assert.equal(manifest.lessons.find(item => item.source === 'archive/same-as-active.json').originalId, ACTIVE_ID)

  // Повтор после сбоя использует тот же план id, а не генерирует новые.
  await rm(join(dir, 'lessons'), { recursive: true, force: true })
  await writeFile(join(dir, 'lesson.json'), JSON.stringify(activeLesson, null, 2))
  const third = await migrateLegacy(dir)
  assert.equal(third.status, 'migrated')
  assert.deepEqual((await readIndex(dir)).lessons.map(item => item.id), ids)
})

test('a corrupt archive does not abort migration and is reported in manifest and result', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir, {
    archives: [
      ['ok.json', archiveLesson1],
      ['broken.json', '{ не json'],
      ['shape.json', JSON.stringify({ schemaVersion: 2, nodes: 5 })],
      ['empty-object.json', JSON.stringify({})],
      ['no-fields.json', JSON.stringify({ foo: 1 })],
    ],
  })
  const result = await migrateLegacy(dir)
  assert.equal(result.status, 'migrated')
  assert.deepEqual(result.brokenArchives.map(item => item.source).sort(), [
    'archive/broken.json', 'archive/empty-object.json', 'archive/no-fields.json', 'archive/shape.json',
  ])
  const index = await readIndex(dir)
  assert.deepEqual(index.lessons.map(item => item.id), [ACTIVE_ID, ARCHIVE1_ID])
  assert.equal(await exists(join(dir, 'archive', 'broken.json')), true)
  assert.equal(await exists(join(dir, 'archive', 'shape.json')), true)
  const manifest = JSON.parse(await readFile(join(dir, result.backup, 'manifest.json'), 'utf8'))
  assert.deepEqual(manifest.brokenArchives.map(item => item.source).sort(), [
    'archive/broken.json', 'archive/empty-object.json', 'archive/no-fields.json', 'archive/shape.json',
  ])
})

test('a corrupt active lesson aborts migration without overwriting it or writing lessons', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir, { active: '{ сломанный json', archives: [['ok.json', archiveLesson1]] })
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  await assert.rejects(migrateLegacy(dir), /повреждён|разобрать/)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal(await exists(join(dir, 'lessons')), false)
  assert.equal(await exists(join(dir, 'backups')), false)
  assert.equal((await legacySnapshot(dir))['lesson.json'], createHash('sha256').update(rootBefore).digest('hex'))
})

test('an empty, invalid or unrecognizable active lesson stops migration without writes', async t => {
  for (const [content, pattern] of [
    ['', /пуст|поврежд/i],
    ['{ сломанный', /поврежд|разобрать/],
    [JSON.stringify({ schemaVersion: 1, topic: 'Старый формат' }), /schemaVersion/i],
    [JSON.stringify({}), /тема|поврежд/i],
  ]) {
    const dir = await newTemp(t)
    await writeFixture(dir, { active: content, archives: [['ok.json', archiveLesson1]] })
    const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
    await assert.rejects(migrateLegacy(dir), pattern)
    assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
    assert.equal(await exists(join(dir, 'lessons')), false)
    assert.equal(await exists(join(dir, 'backups')), false)
  }
})

test('an active lesson with an unsafe id gets a safe UUID and keeps the original in the manifest', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir, { active: { ...activeLesson, id: 'Bad/Id' }, archives: [] })
  const result = await migrateLegacy(dir)
  assert.equal(result.status, 'migrated')
  const [entry] = result.lessons
  assert.match(entry.id, UUID)
  assert.equal(entry.originalId, 'Bad/Id')
  const index = await readIndex(dir)
  assert.deepEqual(index.lessons.map(item => item.id), [entry.id])
  assert.equal(index.defaultLessonId, entry.id)
  assert.equal(JSON.parse(await readFile(join(dir, 'lessons', entry.id, 'lesson.json'), 'utf8')).id, entry.id)
  assert.equal(await exists(join(dir, 'lessons', 'Bad')), false)
  assert.equal(await exists(join(dir, 'Bad')), false)
})

test('a Cyrillic archive file name migrates and is recorded in the backup manifest', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir, { archives: [['старый урок.json', archiveLesson1]] })
  const result = await migrateLegacy(dir)
  assert.equal(result.status, 'migrated')
  assert.deepEqual((await readIndex(dir)).lessons.map(item => item.id), [ACTIVE_ID, ARCHIVE1_ID])
  const manifest = JSON.parse(await readFile(join(dir, result.backup, 'manifest.json'), 'utf8'))
  assert.ok(manifest.files.some(file => file.path === 'archive/старый урок.json'))
  assert.equal(await exists(join(dir, 'archive', 'старый урок.json')), true)
})

test('a filesystem permission error is translated into a Russian migration error', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  const error = Object.assign(new Error('permission denied'), { code: 'EACCES' })
  await assert.rejects(migrateLegacy(dir, {
    hooks: { afterBackup: () => { throw error } },
  }), /Не удалось выполнить миграцию learning\/: ошибка файловой системы \(код EACCES\)/)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal(await exists(join(dir, 'lessons')), false)
})

test('a failure after rename is translated even when the path is Cyrillic and a retry completes', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  const error = Object.assign(
    new Error("EBUSY: resource busy or locked, unlink 'C:\\Учёба\\learning\\lesson.json'"),
    { code: 'EBUSY' },
  )
  let failure
  await assert.rejects(migrateLegacy(dir, {
    hooks: { afterRename: () => { throw error } },
  }), caught => {
    failure = caught
    return caught.message.includes('код EBUSY')
  })
  assert.match(failure.message, /Состояние могло измениться/)
  assert.match(failure.message, /повторите запуск/)
  assert.doesNotMatch(failure.message, /Ничего не изменено/)
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), true)
  const retry = await migrateLegacy(dir)
  assert.equal(retry.status, 'completed')
  assert.equal(await exists(join(dir, 'lesson.json')), false)
})

test('a backup that fails verification after copying prevents the root from being removed', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  await assert.rejects(migrateLegacy(dir, {
    now: new Date('2026-12-30T12:00:00.000Z'),
    hooks: { afterBackup: async ({ backup }) => {
      await writeFile(join(dir, backup, 'lesson.json'), 'испорченная копия')
    } },
  }), /резервн|хеш|поврежд/i)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal(await exists(join(dir, 'lessons')), false)
  const retry = await migrateLegacy(dir)
  assert.equal(retry.status, 'migrated')
  assert.equal(await exists(join(dir, 'lesson.json')), false)
  assert.equal((await readIndex(dir)).lessons.length, 3)
})

const failureHooks = [
  ['afterBackupCopy', 'migrated', 2],
  ['afterBackup', 'migrated', 1],
  ['afterStagingLesson', 'migrated', 1],
  ['afterIndexWrite', 'migrated', 1],
  ['beforeRename', 'migrated', 1],
  ['afterRename', 'completed', 1],
  ['beforeRemoveRoot', 'completed', 1],
  ['afterRemoveRoot', 'already', 1],
]

for (const [hookName, expectedStatus, expectedBackups] of failureHooks) {
  test(`failure injected at ${hookName} keeps source data and a rerun completes without duplicates`, async t => {
    const dir = await newTemp(t)
    await writeFixture(dir)
    const before = await legacySnapshot(dir)
    let fired = false
    await assert.rejects(migrateLegacy(dir, {
      now: new Date('2026-12-30T12:00:00.000Z'),
      hooks: { [hookName]: () => { fired = true; throw new Error(`injected:${hookName}`) } },
    }), new RegExp(`injected:${hookName}`))
    assert.equal(fired, true)

    if (hookName === 'afterRemoveRoot') {
      await assert.rejects(stat(join(dir, 'lesson.json')), error => error.code === 'ENOENT')
    } else {
      assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), await readFile(join(dir, 'backups', (await readdir(join(dir, 'backups'))).sort()[0], 'lesson.json'), 'utf8'))
      assert.equal((await legacySnapshot(dir))['lesson.json'], before['lesson.json'])
    }
    // Общие журналы, граф и archive не тронуты на любом этапе сбоя.
    const afterFailure = await legacySnapshot(dir)
    for (const [path, hash] of Object.entries(before)) {
      if (path === 'lesson.json') continue
      assert.equal(afterFailure[path], hash, path)
    }
    assert.equal(await exists(join(dir, '.lock')), false)

    const retry = await migrateLegacy(dir, { now: new Date('2026-12-30T12:00:00.000Z') })
    assert.equal(retry.status, expectedStatus)
    const index = await readIndex(dir)
    assert.deepEqual(index.lessons.map(item => item.id), [ACTIVE_ID, ARCHIVE1_ID, ARCHIVE2_ID])
    const manifests = (await readdir(join(dir, 'backups'))).filter(name => name.startsWith('0.3.0-'))
    assert.equal(manifests.length, expectedBackups)
    let completeBackups = 0
    for (const name of manifests) {
      if (await exists(join(dir, 'backups', name, 'manifest.json'))) completeBackups++
    }
    assert.equal(completeBackups, 1)
    assert.equal(await exists(join(dir, 'lesson.json')), false)
    assert.equal(await exists(join(dir, '.migration-v0.4.0')), false)
    assert.equal(await exists(join(dir, '.lock')), false)
    assert.equal((await loadLesson(dir)).id, ACTIVE_ID)
    assert.equal((await loadLesson(dir, ARCHIVE2_ID)).id, ARCHIVE2_ID)
  })
}

test('a held file lock makes migration fail cleanly before any writes', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  const before = await walk(dir)
  const { locked: lockedHolder } = await import('../lib/lock.js?holder=migration-test')
  let release
  const held = lockedHolder(dir, () => new Promise(resolve => { release = resolve }), { waitMs: 2000 })
  for (let i = 0; i < 100 && !(await exists(join(dir, '.lock'))); i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(await exists(join(dir, '.lock')), true)
  await assert.rejects(
    migrateLegacy(dir, { lockOptions: { waitMs: 250, retryMs: 10 } }),
    /блокировк/i,
  )
  release()
  await held
  assert.deepEqual(await walk(dir), before)
  assert.equal(await exists(join(dir, 'backups')), false)
  assert.equal(await exists(join(dir, 'lessons')), false)
})

test('root lesson plus matching index is completed only when manifest and hashes match', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await assert.rejects(migrateLegacy(dir, {
    now: new Date('2026-12-30T12:00:00.000Z'),
    hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
  }), /injected:afterRename/)
  // После сбоя есть index + lessons + root.
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), true)
  assert.equal(await exists(join(dir, 'lesson.json')), true)
  const backupsBefore = (await readdir(join(dir, 'backups'))).sort()

  const completed = await migrateLegacy(dir)
  assert.equal(completed.status, 'completed')
  assert.equal(completed.removedRoot, true)
  assert.equal(await exists(join(dir, 'lesson.json')), false)
  assert.equal((await readIndex(dir)).lessons.length, 3)
  assert.deepEqual((await readdir(join(dir, 'backups'))).sort(), backupsBefore)
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), true)

  // Повторное восстановление root с тем же содержимым и другим — разное поведение.
  await writeFile(join(dir, 'lesson.json'), JSON.stringify(activeLesson, null, 2))
  const completedAgain = await migrateLegacy(dir)
  assert.equal(completedAgain.status, 'completed')
  await writeFile(join(dir, 'lesson.json'), JSON.stringify({ ...activeLesson, topic: 'Изменённая тема' }, null, 2))
  const changedRoot = await readFile(join(dir, 'lesson.json'), 'utf8')
  const indexAfter = await sha256(join(dir, 'lessons', 'index.json'))
  await assert.rejects(migrateLegacy(dir), /измен|не совпадает|конфликт/i)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), changedRoot)
  assert.equal(await sha256(join(dir, 'lessons', 'index.json')), indexAfter)
})

test('a root changed between the final check and removal is preserved, not deleted', async t => {
  for (const stage of ['fresh', 'completion']) {
    const dir = await newTemp(t)
    await writeFixture(dir)
    if (stage === 'completion') {
      await assert.rejects(migrateLegacy(dir, {
        now: new Date('2026-12-30T12:00:00.000Z'),
        hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
      }), /injected:afterRename/)
    }
    const changed = JSON.stringify({ ...activeLesson, topic: 'Изменено 0.3.0' }, null, 2)
    await assert.rejects(migrateLegacy(dir, {
      hooks: { beforeRemoveRoot: async () => { await writeFile(join(dir, 'lesson.json'), changed) } },
    }), /изменился|изменено/i)
    assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), changed)
    assert.equal(await exists(join(dir, 'lessons', 'index.json')), true)
    const leftovers = (await readdir(dir)).filter(name => name.startsWith('.lesson.json.migrating-'))
    assert.deepEqual(leftovers, [])
    // Смешанная раскладка после такого конфликта не перезаписывается молча.
    await assert.rejects(migrateLegacy(dir), /изменился|не совпадает|конфликт/i)
  }
})

test('mixed root and index without migration metadata fail closed without writes', async t => {
  const dir = await newTemp(t)
  await createLesson(dir, activeLesson)
  await writeFile(join(dir, 'lesson.json'), JSON.stringify({ ...archiveLesson1, id: 'legacy-root' }, null, 2))
  const before = await walk(dir)
  await assert.rejects(migrateLegacy(dir), /смешан|конфликт|мигр/i)
  const after = await walk(dir)
  assert.deepEqual(after, before)
})

test('matching metadata but missing or damaged backup does not remove the legacy root', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await assert.rejects(migrateLegacy(dir, {
    now: new Date('2026-12-30T12:00:00.000Z'),
    hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
  }), /injected:afterRename/)
  const backupName = (await readdir(join(dir, 'backups')))[0]
  await removeTemp(join(dir, 'backups', backupName))
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  await assert.rejects(migrateLegacy(dir), /резервн|backup|манифест/i)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), true)
})

test('a damaged backup file or changed indexed lesson blocks completion', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await assert.rejects(migrateLegacy(dir, {
    now: new Date('2026-12-30T12:00:00.000Z'),
    hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
  }), /injected:afterRename/)
  const backupName = (await readdir(join(dir, 'backups')))[0]
  const backupLesson = join(dir, 'backups', backupName, 'lesson.json')
  const originalBackupLesson = await readFile(backupLesson, 'utf8')
  await writeFile(backupLesson, originalBackupLesson.replace('Дроби', 'Испорчено'))
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  await assert.rejects(migrateLegacy(dir), /резервн|хеш|поврежд/i)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  await writeFile(backupLesson, originalBackupLesson)

  const lessonFile = join(dir, 'lessons', ARCHIVE1_ID, 'lesson.json')
  const originalLesson = await readFile(lessonFile, 'utf8')
  await writeFile(lessonFile, JSON.stringify({ ...archiveLesson1, topic: 'Изменено после миграции' }, null, 2))
  await assert.rejects(migrateLegacy(dir), /изменился|поврежд|не совпадает/i)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  await writeFile(lessonFile, originalLesson)
  await writeFile(lessonFile, '{ сломанный урок')
  await assert.rejects(migrateLegacy(dir), /повреждён|разобрать|изменился/i)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  await writeFile(lessonFile, originalLesson)
  const completed = await migrateLegacy(dir)
  assert.equal(completed.status, 'completed')
  assert.equal(await exists(join(dir, 'lesson.json')), false)
})

test('empty, corrupt, unknown or unsafe backup manifests block completion without writes', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await assert.rejects(migrateLegacy(dir, {
    now: new Date('2026-12-30T12:00:00.000Z'),
    hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
  }), /injected:afterRename/)
  const backupName = (await readdir(join(dir, 'backups')))[0]
  const manifestPath = join(dir, 'backups', backupName, 'manifest.json')
  const original = await readFile(manifestPath, 'utf8')
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  const cases = [
    ['', /пуст/i],
    ['{', /повреждён|разобрать/i],
    [JSON.stringify({ schemaVersion: 1, kind: 'unknown', files: [] }), /неизвестный тип|повреждён/i],
    [JSON.stringify({ schemaVersion: 1, kind: 'migration', sourceSha256: 'x', activeLessonId: ACTIVE_ID,
      files: [{ path: '../outside', sha256: 'a', size: 1 }], lessons: [] }), /недопустимый путь|повреждён/i],
  ]
  for (const [content, pattern] of cases) {
    await writeFile(manifestPath, content)
    await assert.rejects(migrateLegacy(dir), pattern)
    assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  }
  await writeFile(manifestPath, original)
  const completed = await migrateLegacy(dir)
  assert.equal(completed.status, 'completed')
  assert.equal(await exists(join(dir, 'lesson.json')), false)
})

test('an incomplete set of lesson files prevents completion and keeps the root', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await assert.rejects(migrateLegacy(dir, {
    hooks: { afterRename: () => { throw new Error('injected:afterRename') } },
  }), /injected:afterRename/)
  await rm(join(dir, 'lessons', ARCHIVE1_ID), { recursive: true, force: true })
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  await assert.rejects(migrateLegacy(dir), /отсутств|поврежд|файл/i)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
})

test('staging and lock are invisible to lesson scanning while a failed migration keeps legacy readable', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await assert.rejects(migrateLegacy(dir, {
    hooks: { afterStagingLesson: () => { throw new Error('injected:afterStagingLesson') } },
  }), /injected:afterStagingLesson/)
  assert.equal(await exists(join(dir, '.migration-v0.4.0')), true)
  assert.deepEqual(await orphanedLessonIds(dir), [])
  assert.equal((await loadLesson(dir)).id, ACTIVE_ID)
  assert.equal(await exists(join(dir, 'lessons')), false)
  await assert.rejects(stat(join(dir, '.lock')), error => error.code === 'ENOENT')
})

test('unindexed lesson files are repaired with a backup and without touching lesson contents', async t => {
  const dir = await newTemp(t)
  await createLesson(dir, { ...activeLesson, id: 'lesson-a' })
  await createLesson(dir, { ...archiveLesson1, id: 'lesson-b' }, { makeDefault: false, sessionId: 's1' })
  const lessonBefore = await readFile(join(dir, 'lessons', 'lesson-b', 'lesson.json'), 'utf8')
  await rm(join(dir, 'lessons', 'index.json'))
  assert.deepEqual(await orphanedLessonIds(dir), ['lesson-a', 'lesson-b'])
  await assert.rejects(loadLesson(dir), /Индекс уроков отсутствует/)

  const repaired = await migrateLegacy(dir)
  assert.equal(repaired.status, 'repaired')
  assert.deepEqual(repaired.addedToIndex.sort(), ['lesson-a', 'lesson-b'])
  assert.ok(repaired.backup && repaired.backup.startsWith('backups/'))
  const index = await readIndex(dir)
  assert.deepEqual(index.lessons.map(item => item.id).sort(), ['lesson-a', 'lesson-b'])
  assert.equal(index.defaultLessonId, 'lesson-a')
  assert.equal((await loadLesson(dir)).id, 'lesson-a')
  assert.equal(await readFile(join(dir, 'lessons', 'lesson-b', 'lesson.json'), 'utf8'), lessonBefore)
  assert.equal((await loadLessonForSession(dir, 's1')).id, 'lesson-a')
  const manifest = JSON.parse(await readFile(join(dir, repaired.backup, 'manifest.json'), 'utf8'))
  assert.equal(manifest.kind, 'recovery')
  assert.ok(manifest.files.some(file => file.path === 'lessons/lesson-b/lesson.json'))
})

test('index with an extra valid orphan is repaired under lock and refuses corrupt or missing indexed files', async t => {
  const dir = await newTemp(t)
  await createLesson(dir, { ...activeLesson, id: 'lesson-a' })
  const strayDir = join(dir, 'lessons', 'lesson-stray')
  await mkdir(strayDir)
  await writeFile(join(strayDir, 'lesson.json'), JSON.stringify({ ...archiveLesson2, id: 'lesson-stray' }, null, 2))
  assert.deepEqual(await orphanedLessonIds(dir), ['lesson-a', 'lesson-stray'])
  await assert.rejects(loadLesson(dir), /отсутствующие в индексе/)

  const repaired = await repairLessonIndex(dir)
  assert.equal(repaired.status, 'repaired')
  assert.deepEqual(repaired.addedToIndex, ['lesson-stray'])
  assert.equal((await readIndex(dir)).lessons.length, 2)
  assert.equal((await loadLesson(dir, 'lesson-stray')).id, 'lesson-stray')

  // При наличии индекса и пропавшего файла индекса — fail-closed без записи.
  const indexBefore = await readFile(join(dir, 'lessons', 'index.json'), 'utf8')
  await rm(join(dir, 'lessons', 'lesson-a', 'lesson.json'))
  await assert.rejects(repairLessonIndex(dir), /отсутств|поврежд|файл/i)
  assert.equal(await readFile(join(dir, 'lessons', 'index.json'), 'utf8'), indexBefore)
  assert.equal(await exists(join(dir, 'lesson.json')), false)
})

test('repair refuses to run while a legacy root exists', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  await assert.rejects(repairLessonIndex(dir), /мигр|legacy|старый/i)
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), false)
})

test('repair failures at backup or index write leave lesson files untouched and allow retry', async t => {
  const dir = await newTemp(t)
  await createLesson(dir, { ...activeLesson, id: 'lesson-a' })
  await createLesson(dir, { ...archiveLesson1, id: 'lesson-b' }, { makeDefault: false })
  await rm(join(dir, 'lessons', 'index.json'))
  const lessonsBefore = await walk(join(dir, 'lessons'))

  await assert.rejects(migrateLegacy(dir, {
    hooks: { afterBackup: () => { throw new Error('injected:repair-backup') } },
  }), /injected:repair-backup/)
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), false)
  assert.deepEqual(await walk(join(dir, 'lessons')), lessonsBefore)
  await assert.rejects(repairLessonIndex(dir, {
    hooks: { beforeIndexWrite: () => { throw new Error('injected:repair-index') } },
  }), /injected:repair-index/)
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), false)
  assert.deepEqual(await walk(join(dir, 'lessons')), lessonsBefore)

  const repaired = await repairLessonIndex(dir)
  assert.equal(repaired.status, 'repaired')
  assert.deepEqual(repaired.addedToIndex.sort(), ['lesson-a', 'lesson-b'])
  assert.deepEqual((await readIndex(dir)).lessons.map(item => item.id).sort(), ['lesson-a', 'lesson-b'])
})

test('migration on an empty folder reports no-op without creating files', async t => {
  const dir = await newTemp(t)
  const result = await migrateLegacy(dir)
  assert.equal(result.status, 'empty')
  assert.equal(result.removedRoot, false)
  assert.deepEqual(await readdir(dir), [])
})

test('archive-only legacy folder fails closed instead of being treated as empty', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir, { active: null, archives: [['old.json', archiveLesson1]] })
  await assert.rejects(migrateLegacy(dir), /archive.*без learning\/lesson\.json|активного урока/i)
  assert.equal(await exists(join(dir, 'lessons')), false)
  assert.equal(await exists(join(dir, 'backups')), false)
  assert.equal(await exists(join(dir, 'archive', 'old.json')), true)
})

test('a legacy file changed during staging aborts before renaming lessons', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  const changed = JSON.stringify({ ...activeLesson, topic: 'Другой урок' }, null, 2)
  await assert.rejects(migrateLegacy(dir, {
    hooks: { afterIndexWrite: async () => { await writeFile(join(dir, 'lesson.json'), changed) } },
  }), /изменился во время миграции/i)
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), changed)
  assert.equal(await exists(join(dir, 'lessons')), false)
  const retry = await migrateLegacy(dir)
  assert.equal(retry.status, 'migrated')
  assert.equal((await loadLesson(dir)).topic, 'Другой урок')
})

test('restore from backup returns a legacy lesson while journals and archive remain', async t => {
  const dir = await newTemp(t)
  await writeFixture(dir)
  const rootBefore = await readFile(join(dir, 'lesson.json'), 'utf8')
  const result = await migrateLegacy(dir)
  // Документированная процедура отката: остановить Host, отодвинуть lessons/, вернуть lesson.json из backup.
  await rename(join(dir, 'lessons'), join(dir, 'lessons.removed'))
  await writeFile(join(dir, 'lesson.json'), await readFile(join(dir, result.backup, 'lesson.json')))
  assert.equal(await readFile(join(dir, 'lesson.json'), 'utf8'), rootBefore)
  assert.equal((await loadLesson(dir)).id, ACTIVE_ID)
  assert.equal(await exists(join(dir, 'archive', 'old-1.json')), true)
  assert.equal(await exists(join(dir, 'practice.jsonl')), true)
  assert.equal((await readIndex(dir)), null)
  // Возврат на 0.4.0: убрать восстановленный корень и вернуть lessons/ на место.
  await rm(join(dir, 'lesson.json'))
  await rename(join(dir, 'lessons.removed'), join(dir, 'lessons'))
  assert.equal((await loadLesson(dir)).id, ACTIVE_ID)
  assert.equal((await readIndex(dir)).lessons.length, 3)
})

test('saveLesson remains unchanged for legacy data after migration module exists', async t => {
  const dir = await newTemp(t)
  await saveLesson(dir, activeLesson)
  assert.equal(await exists(join(dir, 'lessons')), false)
  assert.equal((await loadLesson(dir)).id, ACTIVE_ID)
})
