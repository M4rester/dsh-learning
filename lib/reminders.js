/**
 * Напоминания о повторении (D8, T10): одно ежедневное задание Host-wide на рабочую папку.
 * Задание создаётся только по явному включению; по умолчанию напоминаний нет.
 * Настройки и scheduleId хранятся в `learning/reminders.json`, само задание — в `ctx.schedule`.
 */
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { writeAtomic } from './fsutil.js'
import { ensureLessonsMigratedLocked } from './migration.js'
import { listLessons, locked } from './store.js'
import { sameCwd, isValidCwd, workspaceLabel } from './workspace.js'

export const REMINDER_MARKER = '[dsh-learning/reminders/v1]'
export const REMINDER_TITLE_LIMIT = 120
const REMINDER_SCHEMA_VERSION = 1
const REMINDERS_FILE = 'reminders.json'
const REMINDER_DEFAULT_TIME = '09:00'
const REMINDER_AGENT_PRESET = 'learning'
const REMINDER_BODY_LIMIT = 4096
// DSH принимает HH:mm:ss с необязательными 1–3 дробными знаками, а в каталоге отдаёт HH:mm:ss.SSS.
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/
const MESSAGES = {
  unavailable: 'Напоминания недоступны: сервис расписания не подключён в этом Harness.',
  cwd: 'Недопустимая рабочая папка',
  time: 'Недопустимое время напоминания: укажите время в формате ЧЧ:ММ.',
  timeZone: 'Недопустимый часовой пояс: укажите IANA-зону, например Europe/Moscow.',
  folder: 'Рабочая папка недоступна: она не найдена на диске.',
  lessons: 'Нет уроков для напоминаний: сначала начните урок в чате.',
  save: 'Не удалось сохранить настройки напоминаний. Повторите попытку позже.',
  scheduleRead: 'Не удалось прочитать расписание задач. Повторите попытку позже.',
  scheduleWrite: 'Не удалось изменить задание напоминания. Повторите попытку позже.',
}

function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

function truncate(text, limit) {
  const value = String(text ?? '')
  return value.length > limit ? `${value.slice(0, Math.max(0, limit - 1))}…` : value
}

/** Нормализованный путь папки (Windows — без регистра) в компактный ключ рабочей папки. */
export function reminderWorkspaceKey(cwd) {
  const normalized = typeof cwd === 'string' ? resolve(cwd) : ''
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized
  return createHash('sha256').update(key).digest('hex').slice(0, 16)
}

/** Строка-маркер с ключом папки: по ней задание узнаётся среди чужих задач расписания. */
export function reminderMarkerLine(cwd) {
  return `${REMINDER_MARKER} workspace=${reminderWorkspaceKey(cwd)}`
}

export function remindersFilePath(dir) {
  return join(dir, REMINDERS_FILE)
}

export function buildReminderTitle(cwd) {
  const marker = reminderMarkerLine(cwd)
  const label = workspaceLabel(cwd)
  return truncate(`${marker} · Повторение · ${label}`, REMINDER_TITLE_LIMIT)
}

/** Инструкция модели: только проверить сроки и предложить практику, не меняя данные без ученика. */
export function buildReminderPrompt(cwd) {
  return [
    reminderMarkerLine(cwd),
    '',
    'Проверь сроки повторения в этой рабочей папке.',
    'Вызови learn_lessons, чтобы увидеть уроки, и learn_graph, чтобы увидеть сроки повторения.',
    'Предложи короткую практику по 1–3 просроченным или наступившим идеям.',
    'Если просроченного нет — ничего не делай.',
    'Не меняй данные без ответа ученика: не создавай и не переписывай урок, не отвечай за ученика, не записывай практику.',
  ].join('\n')
}

/**
 * Принимает `HH:mm`, `HH:mm:ss` и `HH:mm:ss.SSS` (как отдаёт каталог DSH);
 * возвращает каноническую настройку: `HH:mm`, `HH:mm:ss` или `HH:mm:ss.SSS`.
 */
export function normalizeReminderTime(value) {
  if (typeof value !== 'string') return null
  const match = TIME_PATTERN.exec(value.trim())
  if (!match) return null
  const [, hours, minutes, seconds = '00', fraction = ''] = match
  const millis = fraction === '' ? 0 : Number(fraction.padEnd(3, '0'))
  if (seconds === '00' && millis === 0) return `${hours}:${minutes}`
  if (millis === 0) return `${hours}:${minutes}:${seconds}`
  return `${hours}:${minutes}:${seconds}.${String(millis).padStart(3, '0')}`
}

/** Формат времени для `ctx.schedule` (`HH:mm:ss`); пусто/некорректно — null. */
export function toScheduleTime(value) {
  const normalized = normalizeReminderTime(value)
  if (!normalized) return null
  return normalized.length === 5 ? `${normalized}:00` : normalized
}

export function isValidTimeZone(value) {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.length > 100) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return true
  } catch {
    return false
  }
}

function hostTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

/** Каноническая IANA-зона (DSH сам приводит `europe/moscow` → `Europe/Moscow`); иначе null. */
export function canonicalTimeZone(value) {
  if (!isValidTimeZone(value)) return null
  const trimmed = value.trim()
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone || trimmed
  } catch {
    return null
  }
}

/** Конфиг из файла: отсутствие файла — null (выключено). Повреждённый JSON — ошибка. */
export async function readRemindersConfig(dir) {
  let text
  try {
    text = await readFile(remindersFilePath(dir), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('Файл learning/reminders.json повреждён: не удалось разобрать JSON')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Файл learning/reminders.json повреждён: ожидается объект')
  }
  const normalizedTime = normalizeReminderTime(raw.time)
  const timeZone = typeof raw.timeZone === 'string' ? canonicalTimeZone(raw.timeZone) : null
  return {
    schemaVersion: REMINDER_SCHEMA_VERSION,
    enabled: raw.enabled === true,
    time: normalizedTime,
    timeZone,
    scheduleId: typeof raw.scheduleId === 'string' && raw.scheduleId ? raw.scheduleId : null,
    titleMarker: typeof raw.titleMarker === 'string' && raw.titleMarker ? raw.titleMarker : REMINDER_MARKER,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  }
}

async function saveRemindersConfig(dir, config, write) {
  const value = buildRemindersConfig(config)
  await write(remindersFilePath(dir), JSON.stringify(value, null, 2) + '\n')
  return value
}

/** Единая форма конфига напоминаний (используется и при записи, и в disabled-ветках). */
function buildRemindersConfig({
  enabled = false, time = null, timeZone = null, scheduleId = null, updatedAt = null,
} = {}) {
  return {
    schemaVersion: REMINDER_SCHEMA_VERSION,
    enabled: enabled === true,
    time: normalizeReminderTime(time),
    timeZone: canonicalTimeZone(timeZone),
    scheduleId: typeof scheduleId === 'string' && scheduleId ? scheduleId : null,
    titleMarker: REMINDER_MARKER,
    updatedAt: typeof updatedAt === 'string' ? updatedAt : new Date().toISOString(),
  }
}

/** Фабрика записи конфига с тест-хуком `writeConfig`. */
function configSaver(dir, options) {
  return config => saveRemindersConfig(dir, config, options?.writeConfig ?? writeAtomic)
}

/** Разрешённые поля конфига для ответа API. */
function publicRemindersConfig(config) {
  if (!config) return null
  return {
    schemaVersion: config.schemaVersion,
    enabled: config.enabled === true,
    time: config.time ?? null,
    timeZone: config.timeZone ?? null,
    scheduleId: config.scheduleId ?? null,
    titleMarker: config.titleMarker ?? REMINDER_MARKER,
    updatedAt: config.updatedAt ?? null,
  }
}

/** Задание принадлежит этому плагину и именно этой рабочей папке. */
export function isOwnReminder(entry, cwd) {
  if (!entry || typeof entry !== 'object') return false
  const prompt = typeof entry.prompt === 'string' ? entry.prompt : ''
  const title = typeof entry.title === 'string' ? entry.title : ''
  const marker = reminderMarkerLine(cwd)
  if (!prompt.includes(marker)) return false
  if (!title.includes(REMINDER_MARKER)) return false
  const target = entry.target
  // DSH после первой доставки переписывает target `new_once` на `session`; задание остаётся нашим по маркеру.
  if (target?.kind === 'session') return true
  if (target?.kind !== 'new_once') return false
  if (target.create?.agentPreset !== REMINDER_AGENT_PRESET) return false
  if (typeof target.create?.cwd === 'string' && !sameCwd(target.create.cwd, cwd)) return false
  return true
}

/** Разрешённые поля задачи для ответа API. */
export function reminderSummary(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id) return null
  const last = entry.lastDelivery && typeof entry.lastDelivery === 'object'
    ? {
        scheduledAt: typeof entry.lastDelivery.scheduledAt === 'string' ? entry.lastDelivery.scheduledAt : null,
        deliveredAt: typeof entry.lastDelivery.deliveredAt === 'string' ? entry.lastDelivery.deliveredAt : null,
      }
    : null
  return {
    id: entry.id,
    status: typeof entry.status === 'string' ? entry.status : 'unknown',
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
    scheduledAt: typeof entry.scheduledAt === 'string' ? entry.scheduledAt : null,
    lastDelivery: last,
  }
}

/**
 * `unavailable` — нет сервиса; `error` — не удалось прочитать расписание;
 * `disabled` — выключено; `active`; `paused` — задание на паузе; `orphaned` — включено, но задачи нет.
 */
export function remindersState({ available, config, task, error = false }) {
  if (!available) return 'unavailable'
  if (error) return 'error'
  if (config?.enabled !== true) return 'disabled'
  if (task?.status === 'active') return 'active'
  if (task?.status === 'paused') return 'paused'
  return 'orphaned'
}

export function remindersAvailable(service) {
  return Boolean(service && typeof service.create === 'function' && typeof service.catalog === 'function' && typeof service.edit === 'function')
}

function requireService(service) {
  if (!remindersAvailable(service)) {
    throw httpError(503, 'schedule', MESSAGES.unavailable)
  }
}

async function folderExists(cwd) {
  try {
    const info = await stat(cwd)
    return info.isDirectory()
  } catch {
    return false
  }
}

async function readCatalog(service) {
  requireService(service)
  try {
    const entries = await service.catalog()
    return Array.isArray(entries) ? entries : []
  } catch {
    throw httpError(500, 'schedule', MESSAGES.scheduleRead)
  }
}

/** Собственные задания этой папки по маркеру. */
async function ownReminders(service, cwd) {
  return (await readCatalog(service)).filter(entry => isOwnReminder(entry, cwd))
}

/** Выбор задания для показа/правки: сохранённый id, затем активное, затем на паузе. */
function pickOwnReminder(own, scheduleId) {
  const saved = scheduleId ? own.find(entry => entry.id === scheduleId) : null
  return (saved && saved.status !== 'ended' ? saved : null)
    ?? own.find(entry => entry.status === 'active')
    ?? own.find(entry => entry.status === 'paused')
    ?? null
}

function dailyTiming(time, timeZone) {
  return { kind: 'daily', daily: { time: toScheduleTime(time), time_zone: timeZone } }
}

function reminderTarget(cwd) {
  return { kind: 'new_once', create: { cwd, agentPreset: REMINDER_AGENT_PRESET } }
}

function sameTiming(entry, time, timeZone) {
  return entry?.kind === 'daily'
    && normalizeReminderTime(entry.time) === normalizeReminderTime(time)
    && entry.timeZone === timeZone
}

function sameTarget(entry, cwd) {
  const target = entry?.target
  // Доставленное task DSH хранит как `session`: не перепривязывать его к новой сессии.
  if (target?.kind === 'session') return true
  return target?.kind === 'new_once'
    && target.create?.agentPreset === REMINDER_AGENT_PRESET
    && typeof target.create?.cwd === 'string'
    && sameCwd(target.create.cwd, cwd)
}

function timingForEntry(entry) {
  if (entry?.kind !== 'daily') return null
  const time = normalizeReminderTime(entry.time)
  if (!time || !isValidTimeZone(entry.timeZone)) return null
  return dailyTiming(time, entry.timeZone)
}

function targetForEntry(entry) {
  const target = entry?.target
  if (target?.kind === 'new_once') return { kind: 'new_once', create: { ...target.create } }
  if (target?.kind === 'session' && typeof target.sessionId === 'string') {
    return { kind: 'session', sessionId: target.sessionId }
  }
  return null
}

/**
 * Правка с одним повтором при `schedule_conflict` (перечитать updatedAt) — дубль не создаётся.
 * Возвращает запись задания, `null` при исчезнувшем задании или 409 при повторном конфликте.
 */
async function editTask(service, id, patch, expectedUpdatedAt) {
  const request = { id, action: 'update', patch, expectedUpdatedAt: expectedUpdatedAt ?? null }
  let result
  try {
    result = await service.edit(request)
  } catch {
    throw httpError(500, 'schedule', MESSAGES.scheduleWrite)
  }
  if (result?.code === 'schedule_conflict') {
    let fresh
    try {
      fresh = (await service.catalog()).find(entry => entry?.id === id)
    } catch {
      throw httpError(500, 'schedule', MESSAGES.scheduleRead)
    }
    if (!fresh) return null
    try {
      result = await service.edit({ id, action: 'update', patch, expectedUpdatedAt: fresh.updatedAt ?? null })
    } catch {
      throw httpError(500, 'schedule', MESSAGES.scheduleWrite)
    }
    if (result?.code === 'schedule_conflict') {
      throw httpError(409, 'conflict', 'Расписание изменилось во время сохранения. Повторите попытку.')
    }
  }
  if (result?.code === 'schedule_not_found') return null
  return result && typeof result === 'object' ? result : null
}

async function deleteOwnTask(service, entry) {
  try {
    return await service.edit({ id: entry.id, action: 'delete' })
  } catch {
    throw httpError(500, 'schedule', MESSAGES.scheduleWrite)
  }
}

async function deleteOwnTasks(service, own) {
  for (const entry of own) await deleteOwnTask(service, entry)
}

/** Удалить лишние собственные дубли, кроме сохранённого задания (только по маркеру папки). */
async function deleteDuplicates(service, own, keepId) {
  for (const entry of own) {
    if (!entry?.id || entry.id === keepId) continue
    try {
      await service.edit({ id: entry.id, action: 'delete' })
    } catch {
      // Дубль остаётся, но не мешает основной задаче; следующая сверка попробует снова.
    }
  }
}

/** Создать или обновить одно собственное задание; вызывающий уже держит locked(dir). */
async function applyReminder(service, dir, { cwd, time, timeZone, now, save }) {
  const previous = await readRemindersConfig(dir)
  const own = await ownReminders(service, cwd)
  const existing = pickOwnReminder(own, previous?.scheduleId)

  const desired = {
    title: buildReminderTitle(cwd),
    prompt: buildReminderPrompt(cwd),
    timing: dailyTiming(time, timeZone),
    target: reminderTarget(cwd),
  }
  const patch = {}
  if (existing) {
    if (existing.title !== desired.title) patch.title = desired.title
    if (existing.prompt !== desired.prompt) patch.prompt = desired.prompt
    if (!sameTiming(existing, time, timeZone)) patch.timing = desired.timing
    if (!sameTarget(existing, cwd)) patch.target = desired.target
    if (existing.status === 'paused') patch.active = true
  }

  let current = null
  let createdId = null
  let edited = false
  if (existing) {
    if (Object.keys(patch).length > 0) {
      const result = await editTask(service, existing.id, patch, existing.updatedAt ?? null)
      if (result) {
        current = result
        edited = true
      }
    } else {
      current = existing
    }
  }
  if (!current) {
    try {
      current = await service.create({
        title: desired.title, prompt: desired.prompt, timing: desired.timing, target: desired.target,
      })
    } catch {
      throw httpError(500, 'schedule', 'Не удалось создать задание напоминания. Повторите попытку позже.')
    }
    if (!current?.id) {
      throw httpError(500, 'schedule', 'Сервис расписания вернул некорректный ответ. Повторите попытку позже.')
    }
    createdId = current.id
  }

  await deleteDuplicates(service, own, current.id)

  // DSH может вернуть уже канонизированные time/timeZone: в конфиг пишем ровно то, что у задачи.
  const appliedTime = normalizeReminderTime(current.time) ?? time
  const appliedTimeZone = typeof current.timeZone === 'string'
    ? canonicalTimeZone(current.timeZone) ?? timeZone : timeZone
  const config = buildRemindersConfig({
    enabled: true, time: appliedTime, timeZone: appliedTimeZone, scheduleId: current.id,
    updatedAt: now.toISOString(),
  })
  try {
    const savedConfig = await save(config)
    return { config: savedConfig, task: reminderSummary(current) }
  } catch {
    // Компенсация: созданное задание удаляем, изменённое — возвращаем к прежним значениям.
    try {
      if (createdId) {
        await service.edit({ id: createdId, action: 'delete' })
      } else if (edited && existing) {
        const revert = {}
        if ('title' in patch) revert.title = existing.title
        if ('prompt' in patch) revert.prompt = existing.prompt
        if ('timing' in patch) {
          const timing = timingForEntry(existing)
          if (timing) revert.timing = timing
        }
        if ('target' in patch) {
          const target = targetForEntry(existing)
          if (target) revert.target = target
        }
        if ('active' in patch) revert.active = existing.status === 'active'
        if (Object.keys(revert).length > 0) {
          // DSH сравнивает явный null с отсутствующей ревизией: для отката нужен актуальный updatedAt.
          await service.edit({
            id: existing.id, action: 'update', patch: revert, expectedUpdatedAt: current.updatedAt ?? null,
          })
        }
      }
    } catch {
      // Best-effort: исходная ошибка сохранения важнее вторичного сбоя компенсации.
    }
    throw httpError(500, 'save', 'Не удалось сохранить настройки напоминаний. Изменение расписания отменено.')
  }
}

/** Явные time/timeZone проверяются до миграции: отклонённый запрос не должен менять layout. */
function validateExplicitSettings(options) {
  if (options?.time !== undefined && options.time !== null && normalizeReminderTime(options.time) === null) {
    throw httpError(400, 'time', MESSAGES.time)
  }
  if (options?.timeZone !== undefined && options.timeZone !== null && !isValidTimeZone(options.timeZone)) {
    throw httpError(400, 'timezone', MESSAGES.timeZone)
  }
}

/** Общая преамбула enable/update: сервис, папка, миграция, уроки, настройки под lock. */
async function withReminderSettings(service, dir, options, fn) {
  requireService(service)
  const cwd = options?.cwd
  const now = options?.now ?? new Date()
  if (!isValidCwd(cwd)) throw httpError(400, 'cwd', MESSAGES.cwd)
  validateExplicitSettings(options)
  if (!(await folderExists(cwd))) throw httpError(409, 'folder', MESSAGES.folder)
  return locked(dir, async () => {
    await ensureLessonsMigratedLocked(dir)
    const lessons = await listLessons(dir)
    if (lessons.length === 0) throw httpError(409, 'lessons', MESSAGES.lessons)
    const previous = await readRemindersConfig(dir)
    const settings = resolveSettings(previous, options)
    return fn({ cwd, now, previous, settings, save: configSaver(dir, options) })
  })
}

function resolveSettings(previous, options) {
  const time = options?.time ?? previous?.time ?? REMINDER_DEFAULT_TIME
  const timeZone = options?.timeZone ?? previous?.timeZone ?? hostTimeZone()
  const normalizedTime = normalizeReminderTime(time)
  if (!normalizedTime) {
    throw httpError(400, 'time', MESSAGES.time)
  }
  const canonicalZone = canonicalTimeZone(timeZone)
  if (!canonicalZone) {
    throw httpError(400, 'timezone', MESSAGES.timeZone)
  }
  return { time: normalizedTime, timeZone: canonicalZone }
}

/** Включить (или перенастроить включённое) напоминание: ровно одно собственное задание. */
export async function enableReminder(service, dir, options = {}) {
  return withReminderSettings(service, dir, options, async ({ cwd, now, settings, save }) => {
    return applyReminder(service, dir, { cwd, ...settings, now, save })
  })
}

/** Обновить время/зону. Для включённого — правит то же задание; для выключенного — только настройки. */
export async function updateReminder(service, dir, options = {}) {
  return withReminderSettings(service, dir, options, async ({ cwd, now, previous, settings, save }) => {
    if (previous?.enabled === true) {
      return applyReminder(service, dir, { cwd, ...settings, now, save })
    }
    const config = buildRemindersConfig({
      enabled: false, ...settings, scheduleId: previous?.scheduleId ?? null, updatedAt: now.toISOString(),
    })
    try {
      return { config: await save(config), task: null }
    } catch {
      throw httpError(500, 'save', MESSAGES.save)
    }
  })
}

/** Выключить: удалить только собственные задания (по id и маркеру) и сохранить выключенный конфиг. */
export async function disableReminder(service, dir, options = {}) {
  requireService(service)
  const cwd = options?.cwd
  if (!isValidCwd(cwd)) throw httpError(400, 'cwd', MESSAGES.cwd)
  const now = options?.now ?? new Date()
  const saveConfig = configSaver(dir, options)
  if (!(await folderExists(cwd))) {
    // Папки нет — расписание всё ещё можно почистить по маркеру, но конфиг писать некуда.
    await deleteOwnTasks(service, await ownReminders(service, cwd))
    return { config: null, task: null }
  }
  return locked(dir, async () => {
    const previous = await readRemindersConfig(dir)
    const own = await ownReminders(service, cwd)
    if (previous === null && own.length === 0) {
      // Выключенного конфига ещё нет и своих задач нет: ничего не пишем (idempotent no-op).
      return { config: null, task: null }
    }
    // Запись настроек — изменяющее действие: как и enable/update, завершает отложенную миграцию.
    await ensureLessonsMigratedLocked(dir)
    await deleteOwnTasks(service, own)
    const config = buildRemindersConfig({
      enabled: false,
      time: previous?.time ?? null,
      timeZone: previous?.timeZone ?? null,
      scheduleId: null,
      updatedAt: now.toISOString(),
    })
    try {
      return { config: await saveConfig(config), task: null }
    } catch {
      throw httpError(500, 'save', MESSAGES.save)
    }
  })
}

/** Статус для GET: без записи и без создания задач. */
export async function remindersStatus({ cwd, dir, service, now = new Date() }) {
  const available = remindersAvailable(service)
  const config = await readRemindersConfig(dir)
  let task = null
  let reason = null
  let hasLessons = false
  let catalogFailed = false
  try {
    hasLessons = (await listLessons(dir)).length > 0
  } catch {
    reason = 'Не удалось прочитать список уроков.'
  }
  if (available) {
    try {
      const own = await ownReminders(service, cwd)
      task = reminderSummary(pickOwnReminder(own, config?.scheduleId))
    } catch {
      catalogFailed = true
      reason = 'Не удалось прочитать расписание задач.'
    }
  } else {
    reason = 'Сервис расписания не подключён в этом Harness — напоминания недоступны.'
  }
  return {
    available,
    config: publicRemindersConfig(config),
    task,
    state: remindersState({ available, config, task, error: catalogFailed }),
    hasLessons,
    reason,
    now: now.toISOString(),
  }
}

async function readJsonBody(req, limit = REMINDER_BODY_LIMIT) {
  const chunks = []
  let size = 0
  try {
    for await (const chunk of req) {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buffer.length
      if (size > limit) throw httpError(413, 'body', 'Слишком большой запрос')
      chunks.push(buffer)
    }
  } catch (error) {
    if (error?.status) throw error
    throw httpError(400, 'body', 'Не удалось прочитать тело запроса')
  }
  if (size === 0) throw httpError(400, 'body', 'Пустое тело запроса')
  let value
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw httpError(400, 'body', 'Некорректный JSON в теле запроса')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, 'body', 'Ожидается JSON-объект')
  }
  return value
}

/** Маршрут `/plugins/dsh-learning/reminders`: GET статуса, POST enable/update/disable. */
export function remindersRoute(ctx, config) {
  const dataDir = config?.dataDir ?? 'learning'
  return {
    kind: 'exact', path: '/plugins/dsh-learning/reminders',
    async handler(req, res) {
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      const scheduleOf = () => (typeof ctx.get === 'function' ? ctx.get('schedule') : null)
      const findSession = cwd => {
        const sessions = (ctx.sessions?.list?.() ?? [])
          .filter(session => typeof session?.header?.cwd === 'string' && isAbsolute(session.header.cwd))
        return sessions.find(session => sameCwd(session.header.cwd, cwd)) ?? null
      }
      const workspaceOf = session => ({
        cwd: session.header.cwd,
        label: workspaceLabel(session.header.cwd),
        sessionId: session.id,
      })
      try {
        if (req.method !== 'GET' && req.method !== 'POST') return send(405, { error: 'Метод не поддерживается', code: 'method' })
        if (req.method === 'GET') {
          const params = new URL(req.url, 'http://localhost').searchParams
          const cwd = params.get('cwd')
          if (!isValidCwd(cwd)) return send(400, { error: MESSAGES.cwd, code: 'cwd' })
          const session = findSession(cwd)
          if (!session) return send(404, { error: 'Рабочая папка не найдена среди открытых сессий', code: 'cwd' })
          const dir = isAbsolute(dataDir) ? dataDir : resolve(session.header.cwd, dataDir)
          const status = await remindersStatus({ cwd: session.header.cwd, dir, service: scheduleOf(), now: new Date() })
          return send(200, { ...status, workspace: workspaceOf(session) })
        }
        const body = await readJsonBody(req)
        const action = body.action
        if (action !== 'enable' && action !== 'update' && action !== 'disable') {
          return send(400, { error: 'Неизвестное действие с напоминаниями', code: 'action' })
        }
        const cwd = body.cwd
        if (!isValidCwd(cwd)) return send(400, { error: MESSAGES.cwd, code: 'cwd' })
        const session = findSession(cwd)
        if (!session) return send(404, { error: 'Рабочая папка не найдена среди открытых сессий', code: 'cwd' })
        const dir = isAbsolute(dataDir) ? dataDir : resolve(session.header.cwd, dataDir)
        const service = scheduleOf()
        if (!remindersAvailable(service)) {
          return send(503, { error: MESSAGES.unavailable, code: 'schedule' })
        }
        const options = { cwd: session.header.cwd }
        if (action === 'disable') {
          await disableReminder(service, dir, options)
          const status = await remindersStatus({ cwd: session.header.cwd, dir, service, now: new Date() })
          return send(200, { ...status, workspace: workspaceOf(session) })
        }
        if (body.time !== undefined && body.time !== null && typeof body.time !== 'string') {
          return send(400, { error: MESSAGES.time, code: 'time' })
        }
        if (body.timeZone !== undefined && body.timeZone !== null && typeof body.timeZone !== 'string') {
          return send(400, { error: MESSAGES.timeZone, code: 'timezone' })
        }
        const settings = {
          cwd: session.header.cwd,
          ...(typeof body.time === 'string' ? { time: body.time } : {}),
          ...(typeof body.timeZone === 'string' ? { timeZone: body.timeZone } : {}),
        }
        if (action === 'enable') await enableReminder(service, dir, settings)
        else await updateReminder(service, dir, settings)
        const status = await remindersStatus({ cwd: session.header.cwd, dir, service, now: new Date() })
        return send(200, { ...status, workspace: workspaceOf(session) })
      } catch (error) {
        if (error?.status) return send(error.status, { error: error.message, code: error.code })
        if (typeof error?.message === 'string' && error.message.startsWith('Файл learning/reminders.json повреждён')) {
          return send(500, { error: error.message, code: 'config' })
        }
        return send(500, { error: 'Не удалось выполнить операцию с напоминаниями', code: 'reminders' })
      }
    },
  }
}
