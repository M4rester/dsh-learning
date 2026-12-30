/**
 * Индекс уроков и файлы `learning/lessons/<id>/lesson.json`.
 * Формат `lessons/index.json` (schemaVersion 1) отделён от формата урока (schemaVersion 2).
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { writeAtomic } from './fsutil.js'

export const LEGACY_LESSON_ID = 'legacy'
// Только нижний регистр: NTFS регистронезависим, иначе `Abc` и `abc` — один каталог.
const LESSON_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/
const RESERVED_SESSION_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const nowIso = () => new Date().toISOString()

export function isLessonId(id) {
  return typeof id === 'string' && LESSON_ID.test(id)
}

export function lessonPath(dir, id) {
  if (!isLessonId(id)) throw new Error(`Недопустимый id урока: ${id}`)
  return join(dir, 'lessons', id, 'lesson.json')
}

export function indexOf(dir) {
  return join(dir, 'lessons', 'index.json')
}

export function newLessonIndex() {
  return { schemaVersion: 1, defaultLessonId: null, lessons: [], sessions: {} }
}

export function validateIndex(index) {
  if (!index || typeof index !== 'object' || Array.isArray(index) || index.schemaVersion !== 1 || !Array.isArray(index.lessons)) {
    throw new Error('Файл lessons/index.json повреждён: ожидается schemaVersion 1 и список lessons')
  }
  const ids = new Set()
  for (const item of index.lessons) {
    if (!item || typeof item !== 'object' || !isLessonId(item.id)) {
      throw new Error('Файл lessons/index.json содержит недопустимый id урока')
    }
    if (ids.has(item.id)) throw new Error(`Файл lessons/index.json содержит повторяющийся id урока: ${item.id}`)
    ids.add(item.id)
  }
  if (index.defaultLessonId !== undefined && index.defaultLessonId !== null && !ids.has(index.defaultLessonId)) {
    throw new Error('Файл lessons/index.json ссылается на отсутствующий урок по умолчанию')
  }
  if (index.sessions !== undefined) {
    if (!index.sessions || typeof index.sessions !== 'object' || Array.isArray(index.sessions)) {
      throw new Error('Файл lessons/index.json повреждён: sessions должен быть объектом')
    }
    for (const [sessionId, entry] of Object.entries(index.sessions)) {
      if (!sessionId || RESERVED_SESSION_KEYS.has(sessionId) || !entry || typeof entry !== 'object' || !isLessonId(entry.lessonId) || !ids.has(entry.lessonId)) {
        throw new Error(`Файл lessons/index.json содержит недопустимый выбор урока для сессии ${sessionId || '?'}`)
      }
    }
  }
}

export async function readIndex(dir) {
  let text
  try {
    text = await readFile(indexOf(dir), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  let index
  try {
    index = JSON.parse(text)
  } catch {
    throw new Error('Файл lessons/index.json повреждён: не удалось разобрать JSON')
  }
  validateIndex(index)
  return index
}

export async function writeIndex(dir, index) {
  validateIndex(index)
  await mkdir(join(dir, 'lessons'), { recursive: true })
  await writeAtomic(indexOf(dir), JSON.stringify(index, null, 2))
}

export async function readLessonFile(dir, id) {
  const path = lessonPath(dir, id)
  let text
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  try {
    const lesson = JSON.parse(text)
    if (!lesson || typeof lesson !== 'object' || Array.isArray(lesson)) {
      throw new Error('ожидается JSON-объект')
    }
    return lesson
  } catch {
    throw new Error(`Файл урока ${id} повреждён: не удалось разобрать JSON или это не объект урока`)
  }
}

export async function writeLessonFile(dir, id, lesson) {
  const path = lessonPath(dir, id)
  await mkdir(join(dir, 'lessons', id), { recursive: true })
  await writeAtomic(path, JSON.stringify(lesson, null, 2))
}

/** Список id уроков, файлы которых есть без lessons/index.json (сбой между записями или потеря индекса). */
export async function orphanedLessonIds(dir) {
  let entries
  try {
    entries = await readdir(join(dir, 'lessons'), { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const ids = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !isLessonId(entry.name)) continue
    try {
      await readFile(lessonPath(dir, entry.name), 'utf8')
      ids.push(entry.name)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return ids
}

/** Явный урок > выбор сессии > урок по умолчанию > первый урок. */
export function resolveLessonId(index, { sessionId, lessonId } = {}) {
  if (lessonId !== undefined && lessonId !== null) {
    if (!isLessonId(lessonId)) throw new Error(`Недопустимый id урока: ${lessonId}`)
    if (!index.lessons.some(item => item.id === lessonId)) throw new Error(`Урок ${lessonId} не найден`)
    return lessonId
  }
  if (sessionId !== undefined && sessionId !== null && index.sessions && Object.hasOwn(index.sessions, sessionId)) {
    const chosen = index.sessions?.[sessionId]?.lessonId
    if (chosen && index.lessons.some(item => item.id === chosen)) return chosen
  }
  if (index.defaultLessonId && index.lessons.some(item => item.id === index.defaultLessonId)) return index.defaultLessonId
  return index.lessons[0]?.id ?? null
}

export function setSessionLesson(index, sessionId, lessonId, now = nowIso()) {
  if (typeof sessionId !== 'string' || sessionId === '' || RESERVED_SESSION_KEYS.has(sessionId)) {
    throw new Error('Не указана допустимая сессия для выбора урока')
  }
  if (!isLessonId(lessonId) || !index.lessons.some(item => item.id === lessonId)) throw new Error(`Урок ${lessonId} не найден`)
  index.sessions ??= {}
  index.sessions[sessionId] = { lessonId, updatedAt: now }
  return index
}

export function lessonIdFor(lesson) {
  if (!lesson || typeof lesson !== 'object' || Array.isArray(lesson)) throw new Error('Урок должен быть JSON-объектом')
  const id = lesson?.id
  if (id === undefined || id === null || id === '') return randomUUID()
  if (!isLessonId(id)) throw new Error(`Недопустимый id урока: ${id}`)
  return id
}

export function addLessonRecord(index, lesson, { makeDefault = false, sessionId, now = nowIso() } = {}) {
  if (!lesson || typeof lesson !== 'object' || Array.isArray(lesson)) throw new Error('Урок должен быть JSON-объектом')
  const id = lessonIdFor(lesson)
  if (index.lessons.some(item => item.id === id)) throw new Error(`Урок ${id} уже существует`)
  index.lessons.push({
    id,
    ...(typeof lesson.createdAt === 'string' ? { createdAt: lesson.createdAt } : { createdAt: now }),
    updatedAt: now,
  })
  if (makeDefault || !index.defaultLessonId) index.defaultLessonId = id
  if (sessionId !== undefined) setSessionLesson(index, sessionId, id, now)
  return id
}

export function upsertLessonRecord(index, lesson, { now = nowIso() } = {}) {
  const id = lessonIdFor(lesson)
  const record = index.lessons.find(item => item.id === id)
  if (record) {
    record.updatedAt = now
    return record
  }
  addLessonRecord(index, { ...lesson, id }, { now })
  return index.lessons.find(item => item.id === id)
}
