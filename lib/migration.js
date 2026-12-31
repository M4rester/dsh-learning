/**
 * Ленивая миграция данных 0.3.0 (`lesson.json` + `archive/`) в раскладку 0.4.0
 * (`lessons/index.json` + `lessons/<id>/lesson.json`) и восстановление индекса
 * для уже созданных, но не проиндексированных уроков.
 *
 * Порядок: блокировка → резервная копия с manifest → staging → проверка →
 * атомарный rename каталога lessons → удаление корневого lesson.json.
 * Любой сбой до удаления корня оставляет исходные данные на месте; повторный
 * запуск завершает начатое, не создавая дублей.
 */
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeAtomic } from './fsutil.js'
import {
  isLessonId, newLessonIndex, orphanedLessonIds, readIndex, readLessonFile, validateIndex, writeIndex, lessonPath,
} from './lessons.js'
import { locked } from './lock.js'
import { upgradeLesson } from './store.js'

const LEGACY_VERSION = '0.3.0'
const BACKUP_PREFIX = `${LEGACY_VERSION}-`
const STAGING_DIR = '.migration-v0.4.0'
const LEGACY_TOP_FILES = [
  'propositions.jsonl', 'chains.jsonl', 'sources.jsonl', 'attempts.jsonl', 'practice.jsonl', 'graph.svg', 'graph.md',
]

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const sha256Text = (text) => sha256(Buffer.from(text, 'utf8'))
const FS_ERROR_CODES = new Set(['EACCES', 'EPERM', 'EBUSY', 'EISDIR', 'ENOTDIR', 'ENOSPC', 'EROFS'])
const TRANSLATED_FS_ERROR = Symbol('translatedFsError')

function translateFsError(error) {
  if (error && !error[TRANSLATED_FS_ERROR] && FS_ERROR_CODES.has(error.code)) {
    const translated = new Error(
      `Не удалось выполнить миграцию learning/: ошибка файловой системы (код ${error.code}). Состояние могло измениться; повторите запуск — он безопасно завершит перенос или сообщит, что данные уже готовы.`,
      { cause: error },
    )
    translated[TRANSLATED_FS_ERROR] = true
    return translated
  }
  return error
}

const makeResult = (fields = {}) => ({
  status: 'empty', backup: null, activeLessonId: null, lessons: [], brokenArchives: [],
  removedRoot: false, addedToIndex: [], ...fields,
})
const emptyResult = () => makeResult()

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

async function archiveHasLessons(dir) {
  try {
    const entries = await readdir(join(dir, 'archive'), { withFileTypes: true })
    return entries.some(entry => entry.isFile() && entry.name.endsWith('.json'))
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
    throw error
  }
}

const fsPath = (dir, rel) => join(dir, ...rel.split('/'))
const isSafeRelative = (rel) => typeof rel === 'string' && rel !== '' && !rel.includes('\\') && !rel.startsWith('/')
  && rel.split('/').every((part) => part !== '' && part !== '.' && part !== '..')

function resolveNow(options) {
  const value = options?.now ?? new Date()
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error('Некорректное время миграции')
  return date
}

async function runHook(options, name, info) {
  const hook = options?.hooks?.[name]
  if (typeof hook === 'function') await hook(info)
}

async function fileInfo(dir, rel) {
  const data = await readFile(fsPath(dir, rel))
  return { path: rel, sha256: sha256(data), size: data.length }
}

async function walkFiles(root, prefix = '') {
  const out = []
  let entries
  try {
    entries = await readdir(join(root, prefix), { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return out
    throw error
  }
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...await walkFiles(root, rel))
    else if (entry.isFile() && !entry.name.endsWith('.tmp')) out.push({ rel, fs: join(root, rel) })
  }
  return out
}

/** Файлы legacy-формата: корневой урок, archive/ и общие журналы/граф (только существующие). */
async function collectLegacyFiles(dir, rootHash, rootText) {
  const files = []
  for (const name of ['lesson.json', ...LEGACY_TOP_FILES]) {
    if (name === 'lesson.json') {
      files.push({ path: 'lesson.json', sha256: rootHash, size: Buffer.byteLength(rootText, 'utf8') })
      continue
    }
    if (await exists(join(dir, name))) files.push(await fileInfo(dir, name))
  }
  for (const entry of await walkFiles(join(dir, 'archive'))) {
    files.push(await fileInfo(dir, `archive/${entry.rel}`))
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

/** Файлы lessons/ для резервной копии восстановления индекса. */
async function collectLessonsFiles(dir) {
  const files = []
  for (const entry of await walkFiles(join(dir, 'lessons'))) {
    files.push(await fileInfo(dir, `lessons/${entry.rel}`))
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

function sameFiles(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((file, index) => file.path === b[index].path && file.sha256 === b[index].sha256 && file.size === b[index].size)
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
    || manifest.schemaVersion !== 1 || !Array.isArray(manifest.files)) {
    throw new Error('Манифест резервной копии повреждён')
  }
  if (manifest.kind === 'migration') {
    if (typeof manifest.sourceSha256 !== 'string' || typeof manifest.activeLessonId !== 'string'
      || !Array.isArray(manifest.lessons)) {
      throw new Error('Манифест резервной копии повреждён: не хватает данных миграции')
    }
  } else if (manifest.kind !== 'recovery') {
    throw new Error('Манифест резервной копии повреждён: неизвестный тип')
  }
  for (const file of manifest.files) {
    if (!file || !isSafeRelative(file.path) || typeof file.sha256 !== 'string' || !Number.isInteger(file.size)) {
      throw new Error('Манифест резервной копии содержит недопустимый путь или хеш')
    }
  }
  for (const entry of manifest.lessons ?? []) {
    if (!entry || !isLessonId(entry.id) || typeof entry.source !== 'string' || typeof entry.sha256 !== 'string') {
      throw new Error('Манифест резервной копии содержит недопустимую запись урока')
    }
  }
}

async function readManifest(dir, backupRel) {
  let text
  try {
    text = await readFile(fsPath(dir, `${backupRel}/manifest.json`), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Резервная копия ${backupRel} не найдена: нет manifest.json`)
    throw error
  }
  if (text.trim() === '') throw new Error(`Манифест резервной копии ${backupRel} пуст`)
  let manifest
  try {
    manifest = JSON.parse(text)
  } catch {
    throw new Error(`Манифест резервной копии ${backupRel} повреждён: не удалось разобрать JSON`)
  }
  validateManifest(manifest)
  return manifest
}

async function verifyBackupFiles(dir, backupRel, manifest) {
  for (const file of manifest.files) {
    let data
    try {
      data = await readFile(fsPath(dir, `${backupRel}/${file.path}`))
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`Резервная копия ${backupRel} неполная: отсутствует ${file.path}`)
      throw error
    }
    if (sha256(data) !== file.sha256 || data.length !== file.size) {
      throw new Error(`Резервная копия ${backupRel} повреждена: не совпадает хеш ${file.path}`)
    }
  }
}

async function nextBackupName(dir, prefix, stamp) {
  const backupsRoot = join(dir, 'backups')
  await mkdir(backupsRoot, { recursive: true })
  const base = `${prefix}-${stamp}`
  for (let index = 1; ; index++) {
    const name = index === 1 ? base : `${base}-${index}`
    try {
      await mkdir(join(backupsRoot, name))
      return { name, path: join(backupsRoot, name), rel: `backups/${name}` }
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
}

/** Скопировать файлы в backups/<prefix>-<stamp>/ и записать manifest. */
async function createBackup(dir, files, manifest, options, { prefix, stamp, hooks = true }) {
  const backup = await nextBackupName(dir, prefix, stamp)
  for (const file of files) {
    const target = fsPath(backup.path, file.path)
    await mkdir(dirname(target), { recursive: true })
    await copyFile(fsPath(dir, file.path), target)
  }
  if (hooks) await runHook(options, 'afterBackupCopy', { backup: backup.rel, files })
  await writeAtomic(join(backup.path, 'manifest.json'), JSON.stringify({ ...manifest, backup: backup.rel, files }, null, 2))
  if (hooks) await runHook(options, 'afterBackup', { backup: backup.rel, manifest: { ...manifest, files } })
  return backup.rel
}

function stampOf(date) {
  return date.toISOString().replace(/[:.]/g, '-')
}

function parseLessonObject(text, source) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`Файл урока ${source} повреждён: не удалось разобрать JSON`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Файл урока ${source} повреждён: ожидается JSON-объект`)
  }
  return parsed
}

function assertRecognizableLesson(lesson, source) {
  if (typeof lesson.topic !== 'string' || lesson.topic.trim() === '') {
    throw new Error(`Файл урока ${source} повреждён: не указана тема урока`)
  }
}

function readLessonSource(text, source) {
  const parsed = parseLessonObject(text, source)
  const originalId = parsed.id
  const lesson = upgradeLesson(parsed)
  assertRecognizableLesson(lesson, source)
  return { lesson, originalId }
}

function readRootLesson(text) {
  return readLessonSource(text, 'learning/lesson.json')
}

async function readArchiveSources(dir, brokenArchives) {
  const archiveDir = join(dir, 'archive')
  let entries
  try {
    entries = await readdir(archiveDir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  }
  const sources = []
  for (const entry of entries.filter(item => item.isFile() && item.name.endsWith('.json')).sort((a, b) => a.name.localeCompare(b.name))) {
    const source = `archive/${entry.name}`
    try {
      const text = await readFile(join(archiveDir, entry.name), 'utf8')
      sources.push({ source, textHash: sha256Text(text), ...readLessonSource(text, source) })
    } catch (error) {
      brokenArchives.push({ source, error: error.message })
    }
  }
  return sources
}

/**
 * Собрать план id/содержимого уроков. Если передан manifest прошлой попытки,
 * id берутся из него и хеши должны совпасть; иначе план считается несовместимым.
 */
function buildPlan(sources, manifest) {
  const previous = new Map((manifest?.lessons ?? []).map(entry => [entry.source, entry]))
  const used = new Set()
  const plan = []
  for (const source of sources) {
    const prior = previous.get(source.source)
    let id
    if (prior) {
      if (!isLessonId(prior.id) || used.has(prior.id)) return null
      id = prior.id
    } else if (manifest) {
      return null
    } else {
      id = isLessonId(source.originalId) && !used.has(source.originalId) ? source.originalId : randomUUID()
    }
    used.add(id)
    const lesson = { ...source.lesson, id }
    const text = JSON.stringify(lesson, null, 2)
    const hash = sha256Text(text)
    if (prior && prior.sha256 !== hash) return null
    plan.push({ id, source: source.source, originalId: source.originalId, lesson, text, sha256: hash })
  }
  if (manifest && (plan.length !== manifest.lessons.length || plan[0]?.id !== manifest.activeLessonId)) return null
  return plan
}

function planToManifestLessons(plan) {
  return plan.map(entry => ({
    id: entry.id,
    source: entry.source,
    ...(entry.originalId !== undefined && { originalId: entry.originalId }),
    sha256: entry.sha256,
  }))
}

function buildIndex(plan, { rootHash, backupRel, now }) {
  return {
    schemaVersion: 1,
    defaultLessonId: plan[0].id,
    lessons: plan.map(entry => ({
      id: entry.id,
      createdAt: typeof entry.lesson.createdAt === 'string' ? entry.lesson.createdAt : now,
      updatedAt: now,
    })),
    sessions: {},
    migratedFrom: {
      layout: '0.3.0',
      activeLessonId: plan[0].id,
      sourceSha256: rootHash,
      backup: backupRel,
      at: now,
    },
  }
}

async function verifyStaged(dir, stagedLessons, index, plan) {
  let stagedIndex
  try {
    stagedIndex = JSON.parse(await readFile(join(stagedLessons, 'index.json'), 'utf8'))
  } catch {
    throw new Error('Проверка staged-данных не прошла: lessons/index.json повреждён')
  }
  validateIndex(stagedIndex)
  assertSameIndex(stagedIndex, index)
  for (const entry of plan) {
    const text = await readFile(join(stagedLessons, entry.id, 'lesson.json'), 'utf8')
    if (sha256Text(text) !== entry.sha256) {
      throw new Error(`Проверка staged-данных не прошла для урока ${entry.id}`)
    }
    const lesson = parseLessonObject(text, `staged lessons/${entry.id}/lesson.json`)
    upgradeLesson(lesson)
    if (lesson.id !== entry.id) throw new Error(`Проверка staged-данных не прошла: id урока ${entry.id} не совпадает`)
  }
  assertSameIds(stagedIndex.lessons.map(item => item.id), plan.map(entry => entry.id))
  const entries = await readdir(stagedLessons, { withFileTypes: true })
  const dirs = entries.filter(item => item.isDirectory()).map(item => item.name).sort()
  assertSameIds(dirs, plan.map(entry => entry.id).sort())
  const extra = entries.filter(item => item.isFile() && item.name !== 'index.json')
  if (extra.length > 0) throw new Error('Проверка staged-данных не прошла: лишние файлы в lessons/')
}

function assertSameIds(actual, expected) {
  if (actual.length !== expected.length || actual.some((id, index) => id !== expected[index])) {
    throw new Error('Проверка staged-данных не прошла: состав уроков не совпадает с планом')
  }
}

function assertSameIndex(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error('Проверка staged-данных не прошла: lessons/index.json не совпадает с планом')
  }
}

async function findReusableBackup(dir, files, rootHash) {
  let entries
  try {
    entries = await readdir(join(dir, 'backups'), { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  const names = entries.filter(item => item.isDirectory() && item.name.startsWith(BACKUP_PREFIX))
    .map(item => item.name).sort().reverse()
  for (const name of names) {
    const rel = `backups/${name}`
    let manifest
    try {
      manifest = await readManifest(dir, rel)
    } catch {
      continue
    }
    if (manifest.kind !== 'migration' || manifest.sourceSha256 !== rootHash) continue
    if (!sameFiles(manifest.files, files)) continue
    try {
      await verifyBackupFiles(dir, rel, manifest)
    } catch {
      continue
    }
    return { rel, manifest }
  }
  return null
}

async function assertLegacySnapshot(dir, rootHash, sources) {
  let rootText
  try {
    rootText = await readFile(join(dir, 'lesson.json'), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Корневой learning/lesson.json исчез во время миграции. Ничего не изменено; повторите миграцию.')
    throw error
  }
  if (sha256Text(rootText) !== rootHash) {
    throw new Error('Корневой learning/lesson.json изменился во время миграции. Ничего не изменено; повторите миграцию.')
  }
  for (const source of sources.slice(1)) {
    let data
    try {
      data = await readFile(fsPath(dir, source.source))
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`Файл ${source.source} исчез во время миграции. Ничего не изменено; повторите миграцию.`)
      throw error
    }
    if (sha256(data) !== source.textHash) {
      throw new Error(`Файл ${source.source} изменился во время миграции. Ничего не изменено; повторите миграцию.`)
    }
  }
}

async function migrateFresh(dir, options, rootText) {
  const rootInfo = readRootLesson(rootText)
  const rootHash = sha256Text(rootText)
  const brokenArchives = []
  const archiveSources = await readArchiveSources(dir, brokenArchives)
  const sources = [
    { source: 'lesson.json', textHash: rootHash, lesson: rootInfo.lesson, originalId: rootInfo.originalId },
    ...archiveSources,
  ]
  if (await exists(join(dir, 'lessons'))) {
    throw new Error('Обнаружены старый learning/lesson.json и папка learning/lessons. Восстановите данные, не перезаписывая ни один из вариантов.')
  }
  const nowDate = resolveNow(options)
  const now = nowDate.toISOString()
  const files = await collectLegacyFiles(dir, rootHash, rootText)
  await assertLegacySnapshot(dir, rootHash, sources)
  const reusable = await findReusableBackup(dir, files, rootHash)
  const reusedPlan = reusable ? buildPlan(sources, reusable.manifest) : null
  let plan
  let manifest
  let backupRel
  if (reusedPlan) {
    plan = reusedPlan
    backupRel = reusable.rel
    manifest = reusable.manifest
  } else {
    plan = buildPlan(sources, null)
    manifest = {
      schemaVersion: 1,
      kind: 'migration',
      createdAt: now,
      sourceSha256: rootHash,
      activeLessonId: plan[0].id,
      lessons: planToManifestLessons(plan),
      brokenArchives,
      files,
    }
    backupRel = await createBackup(dir, files, manifest, options, { prefix: LEGACY_VERSION, stamp: stampOf(nowDate) })
  }
  await verifyBackupFiles(dir, backupRel, manifest)
  const index = buildIndex(plan, { rootHash, backupRel, now })
  const stagingRoot = join(dir, STAGING_DIR)
  await rm(stagingRoot, { recursive: true, force: true })
  const stagedLessons = join(stagingRoot, 'lessons')
  await mkdir(stagedLessons, { recursive: true })
  for (const entry of plan) {
    const target = join(stagedLessons, entry.id, 'lesson.json')
    await mkdir(dirname(target), { recursive: true })
    await writeAtomic(target, entry.text)
    await runHook(options, 'afterStagingLesson', { id: entry.id, source: entry.source })
  }
  await writeAtomic(join(stagedLessons, 'index.json'), JSON.stringify(index, null, 2))
  await runHook(options, 'afterIndexWrite', { index, staging: STAGING_DIR })
  await verifyStaged(dir, stagedLessons, index, plan)
  await assertLegacySnapshot(dir, rootHash, sources)
  await runHook(options, 'beforeRename', { staging: STAGING_DIR, target: 'lessons' })
  await rename(stagedLessons, join(dir, 'lessons'))
  await runHook(options, 'afterRename', {})
  await rm(stagingRoot, { recursive: true, force: true })
  await runHook(options, 'beforeRemoveRoot', {})
  await removeVerifiedRoot(dir, rootHash)
  await runHook(options, 'afterRemoveRoot', {})
  return makeResult({
    status: 'migrated',
    backup: backupRel,
    activeLessonId: plan[0].id,
    lessons: planToManifestLessons(plan),
    brokenArchives,
    removedRoot: true,
  })
}

async function readRootText(dir) {
  try {
    return await readFile(join(dir, 'lesson.json'), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function unindexedIds(index, onDisk) {
  const indexed = new Set(index.lessons.map(item => item.id))
  return onDisk.filter(id => !indexed.has(id))
}

/**
 * Атомарно захватить корневой lesson.json, сверить его хеш и удалить только захваченный
 * файл. Новый lesson.json, появившийся во время миграции, не удаляется.
 */
async function removeVerifiedRoot(dir, expectedHash) {
  const root = join(dir, 'lesson.json')
  const captured = join(dir, `.lesson.json.migrating-${randomUUID()}`)
  try {
    await rename(root, captured)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  const text = await readFile(captured, 'utf8')
  if (sha256Text(text) !== expectedHash) {
    if (!(await exists(root))) await rename(captured, root)
    throw new Error('Корневой learning/lesson.json изменился во время миграции. Ничего не удалено; восстановите данные из learning/backups.')
  }
  await unlink(captured)
  if (await exists(root)) {
    throw new Error('Во время миграции появился новый learning/lesson.json. Уроки перенесены в learning/lessons, новый корневой файл оставлен без изменений; разберитесь с конфликтом вручную.')
  }
}

async function loadIndexedLessons(dir, index) {
  const loaded = new Map()
  for (const item of index.lessons) {
    const lesson = await readLessonFile(dir, item.id)
    if (lesson === null) {
      throw new Error(`В learning/lessons отсутствует файл урока ${item.id}, указанный в индексе. Ничего не изменено.`)
    }
    upgradeLesson(lesson)
    loaded.set(item.id, lesson)
  }
  return loaded
}

async function assertIndexFilesComplete(dir, index) {
  await loadIndexedLessons(dir, index)
  const unindexed = unindexedIds(index, await orphanedLessonIds(dir))
  if (unindexed.length > 0) {
    throw new Error(`В learning/lessons найдены файлы уроков, отсутствующие в индексе: ${unindexed.join(', ')}. Ничего не изменено.`)
  }
}

function validateBackupRel(rel) {
  if (!isSafeRelative(rel) || rel.split('/').length !== 2 || rel.split('/')[0] !== 'backups') {
    throw new Error('В lessons/index.json указан недопустимый путь резервной копии')
  }
  return rel
}

async function completeInterrupted(dir, options, rootText, index) {
  const rootHash = sha256Text(rootText)
  const meta = index.migratedFrom
  if (!meta || meta.layout !== '0.3.0') {
    throw new Error('Обнаружены одновременно learning/lesson.json и learning/lessons/index.json без сведений о миграции. Восстановите данные, не перезаписывая ни один из вариантов.')
  }
  if (meta.sourceSha256 !== rootHash) {
    throw new Error('Корневой learning/lesson.json изменился после начала миграции: его хеш не совпадает с индексом. Ничего не изменено; восстановите данные из learning/backups.')
  }
  const backupRel = validateBackupRel(meta.backup)
  const manifest = await readManifest(dir, backupRel)
  if (manifest.kind !== 'migration' || manifest.sourceSha256 !== rootHash || manifest.activeLessonId !== meta.activeLessonId) {
    throw new Error('Манифест резервной копии не совпадает с начатой миграцией. Ничего не изменено.')
  }
  const rootEntry = manifest.files.find(file => file.path === 'lesson.json')
  if (!rootEntry || rootEntry.sha256 !== rootHash) {
    throw new Error('Резервная копия не содержит исходного lesson.json, соответствующего текущему корневому файлу. Ничего не изменено.')
  }
  await verifyBackupFiles(dir, backupRel, manifest)
  for (const entry of manifest.lessons) {
    if (!index.lessons.some(item => item.id === entry.id)) {
      throw new Error(`Индекс уроков не содержит урок ${entry.id} из начатой миграции. Ничего не изменено.`)
    }
    let text
    try {
      text = await readFile(lessonPath(dir, entry.id), 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`Не найден файл урока ${entry.id} из начатой миграции. Ничего не изменено.`)
      throw error
    }
    if (sha256Text(text) !== entry.sha256) {
      throw new Error(`Файл урока ${entry.id} изменился после начала миграции. Ничего не изменено.`)
    }
  }
  if (index.defaultLessonId !== meta.activeLessonId) {
    throw new Error('Урок по умолчанию в индексе не совпадает с активным уроком миграции. Ничего не изменено.')
  }
  await assertIndexFilesComplete(dir, index)
  const staged = join(dir, STAGING_DIR)
  if (await exists(staged)) await rm(staged, { recursive: true, force: true })
  await runHook(options, 'beforeRemoveRoot', {})
  await removeVerifiedRoot(dir, rootHash)
  return makeResult({
    status: 'completed',
    backup: backupRel,
    activeLessonId: meta.activeLessonId,
    lessons: manifest.lessons,
    brokenArchives: manifest.brokenArchives ?? [],
    removedRoot: true,
  })
}

async function validateOrphan(dir, id) {
  const lesson = await readLessonFile(dir, id)
  if (lesson === null) throw new Error(`Файл урока ${id} не найден`)
  upgradeLesson(lesson)
  if (lesson.id !== id) {
    throw new Error(`Файл урока ${id} повреждён: id внутри файла не совпадает с каталогом. Ничего не изменено.`)
  }
  return lesson
}

async function repairLocked(dir, options) {
  if (await exists(join(dir, 'lesson.json'))) {
    throw new Error('Данные 0.3.0 ещё не мигрированы: сначала выполните миграцию learning/')
  }
  const nowDate = resolveNow(options)
  const now = nowDate.toISOString()
  const index = await readIndex(dir)
  const onDisk = (await orphanedLessonIds(dir)).sort()
  if (index) {
    await loadIndexedLessons(dir, index)
    const orphans = unindexedIds(index, onDisk)
    if (orphans.length === 0) {
      return makeResult({ status: 'already', activeLessonId: index.defaultLessonId ?? null })
    }
    return repairOrphans(dir, options, index, orphans, nowDate, now)
  }
  if (onDisk.length === 0) return emptyResult()
  return repairOrphans(dir, options, null, onDisk, nowDate, now)
}

async function repairOrphans(dir, options, index, orphans, nowDate, now) {
  const lessons = new Map()
  for (const id of orphans) lessons.set(id, await validateOrphan(dir, id))
  const files = await collectLessonsFiles(dir)
  const manifest = {
    schemaVersion: 1,
    kind: 'recovery',
    createdAt: now,
    addedToIndex: [...orphans],
  }
  const backupRel = await createBackup(dir, files, manifest, options, {
    prefix: 'recovery', stamp: stampOf(nowDate),
  })
  const next = index ?? newLessonIndex()
  for (const id of orphans) {
    const lesson = lessons.get(id)
    next.lessons.push({
      id,
      createdAt: typeof lesson.createdAt === 'string' ? lesson.createdAt : now,
      updatedAt: now,
    })
  }
  if (!index) {
    next.defaultLessonId = orphans.includes('legacy') ? 'legacy' : orphans[0]
    next.sessions ??= {}
  }
  validateIndex(next)
  await runHook(options, 'beforeIndexWrite', { index: next })
  await writeIndex(dir, next)
  await runHook(options, 'afterIndexWrite', { index: next })
  return makeResult({
    status: 'repaired',
    backup: backupRel,
    activeLessonId: next.defaultLessonId ?? null,
    addedToIndex: [...orphans],
  })
}

async function migrateState(dir, options) {
  const rootText = await readRootText(dir)
  const index = await readIndex(dir)
  if (rootText === null) {
    return repairLocked(dir, options)
  }
  if (rootText.trim() === '') throw new Error('Файл урока learning/lesson.json пуст или повреждён: нет JSON')
  if (index) return completeInterrupted(dir, options, rootText, index)
  return migrateFresh(dir, options, rootText)
}

/**
 * Мигрировать legacy-папку или восстановить индекс уроков.
 * Возвращает отчёт со статусом: migrated | completed | already | repaired | empty.
 */
export async function migrateLegacy(dir, options = {}) {
  try {
    return await locked(dir, () => migrateLegacyLocked(dir, options), options.lockOptions)
  } catch (error) {
    throw translateFsError(error)
  }
}

/**
 * То же, что migrateLegacy, но вызывающий уже держит locked(dir).
 * Не берёт файловую блокировку повторно, поэтому не блокирует сам себя.
 */
export async function migrateLegacyLocked(dir, options = {}) {
  try {
    if (!(await exists(join(dir, 'lesson.json'))) && !(await exists(join(dir, 'lessons')))) {
      if (await archiveHasLessons(dir)) {
        throw new Error('Найдены archive/*.json без learning/lesson.json. Восстановите корневой урок из резервной копии или перенесите archive вручную: 0.4.0 не может считать такие данные без активного урока.')
      }
      return emptyResult()
    }
    return await migrateState(dir, options)
  } catch (error) {
    throw translateFsError(error)
  }
}

/**
 * Быстрая проверка перед записью из инструментов (вызывающий уже держит locked(dir)):
 * завершённая миграция не перечитывает все уроки, но неиндексированные файлы лечит.
 */
export async function ensureLessonsMigratedLocked(dir, options = {}) {
  try {
    if (!(await exists(join(dir, 'lesson.json'))) && !(await exists(join(dir, 'lessons')))) {
      if (await archiveHasLessons(dir)) {
        throw new Error('Найдены archive/*.json без learning/lesson.json. Восстановите корневой урок из резервной копии или перенесите archive вручную: 0.4.0 не может считать такие данные без активного урока.')
      }
      return emptyResult()
    }
    if (!(await exists(join(dir, 'lesson.json'))) && await exists(join(dir, 'lessons', 'index.json'))) {
      const index = await readIndex(dir)
      if (index && unindexedIds(index, await orphanedLessonIds(dir)).length === 0) {
        return makeResult({ status: 'already', activeLessonId: index.defaultLessonId ?? null })
      }
    }
    return await migrateState(dir, options)
  } catch (error) {
    throw translateFsError(error)
  }
}

/** Восстановить lessons/index.json по файлам уроков; требуется резервная копия каждого изменения. */
export async function repairLessonIndex(dir, options = {}) {
  try {
    if (await exists(join(dir, 'lesson.json'))) {
      throw new Error('Данные 0.3.0 ещё не мигрированы: сначала выполните миграцию learning/')
    }
    if (!(await exists(join(dir, 'lessons')))) return emptyResult()
    return await locked(dir, () => repairLocked(dir, options), options.lockOptions)
  } catch (error) {
    throw translateFsError(error)
  }
}
