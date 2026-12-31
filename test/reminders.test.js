import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createLesson, listLessons, saveLesson } from '../lib/store.js'
import {
  REMINDER_MARKER,
  REMINDER_TITLE_LIMIT,
  buildReminderPrompt,
  buildReminderTitle,
  disableReminder,
  enableReminder,
  isOwnReminder,
  isValidTimeZone,
  normalizeReminderTime,
  readRemindersConfig,
  reminderMarkerLine,
  reminderSummary,
  reminderWorkspaceKey,
  remindersAvailable,
  remindersFilePath,
  remindersRoute,
  remindersState,
  remindersStatus,
  toScheduleTime,
  updateReminder,
} from '../lib/reminders.js'
import { removeTemp } from '../test-helpers/temp.js'

const NOW = new Date('2026-06-10T12:00:00.000Z')
const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
// DSH хранит время как HH:mm:ss.SSS, даже если на входе было HH:mm:ss.
const withMillis = value => {
  if (value.length === 5) return value + ':00.000'
  if (value.length === 8) return value + '.000'
  const [main, fraction] = value.split('.')
  return `${main}.${fraction.padEnd(3, '0')}`
}
// DSH канонизирует IANA-зону (europe/moscow → Europe/Moscow).
const canonicalZone = value => new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone

/** Подделка Host-сервиса schedule: create/catalog/edit с ожидаемым контрактом DSH. */
function fakeSchedule(options = {}) {
  let seq = 0
  let clock = 0
  let conflictPending = Boolean(options.conflictOnFirstEdit)
  const tasks = []
  const calls = { create: [], edit: [], catalog: 0 }
  const stamp = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++clock)).toISOString()
  const service = {
    tasks, calls,
    async create(request) {
      calls.create.push(clone(request))
      if (options.failCreate) throw new Error('create failed')
      seq += 1
      const entry = {
        id: `task-${seq}`,
        kind: request.timing.kind,
        time: request.timing.kind === 'daily' ? withMillis(request.timing.daily.time) : undefined,
        timeZone: request.timing.kind === 'daily' ? canonicalZone(request.timing.daily.time_zone) : undefined,
        title: request.title,
        prompt: request.prompt,
        target: request.target?.kind === 'new_once'
          ? { kind: 'new_once', sessionId: `task-session-${seq}`, create: { ...(request.target.create ?? {}) } }
          : clone(request.target),
        involvedSessionIds: [],
        status: 'active',
        createdAt: stamp(),
        updatedAt: stamp(),
        scheduledAt: '2026-01-02T06:00:00.000Z',
      }
      tasks.push(entry)
      return clone(entry)
    },
    async catalog() {
      calls.catalog += 1
      if (options.failCatalog) throw new Error('catalog failed')
      return clone(tasks)
    },
    /** Имитация первой доставки DSH: target new_once → session, появляется lastDelivery. */
    deliver(id) {
      const entry = tasks.find(task => task.id === id)
      if (!entry) return null
      entry.target = { kind: 'session', sessionId: entry.target?.sessionId ?? 'task-session-delivered' }
      entry.lastDelivery = {
        scheduledAt: stamp(),
        deliveredAt: stamp(),
        messageId: `message-${entry.id}`,
        targetSessionId: entry.target.sessionId,
      }
      entry.updatedAt = stamp()
      return clone(entry)
    },
    async edit(request) {
      calls.edit.push(clone(request))
      if (options.failEdit) throw new Error('edit failed')
      const entry = tasks.find(task => task.id === request.id)
      if (!entry) return { id: request.id, code: 'schedule_not_found' }
      // Как в DSH: явный null сравнивается с ревизией и конфликтует с существующим updatedAt.
      if (request.expectedUpdatedAt !== undefined && request.expectedUpdatedAt !== entry.updatedAt) {
        return { id: request.id, code: 'schedule_conflict' }
      }
      if (request.action === 'delete') {
        tasks.splice(tasks.indexOf(entry), 1)
        return { id: request.id, deleted: true }
      }
      if (options.conflictAlways) {
        entry.updatedAt = stamp()
        return { id: request.id, code: 'schedule_conflict' }
      }
      if (conflictPending) {
        conflictPending = false
        entry.updatedAt = stamp()
        return { id: request.id, code: 'schedule_conflict' }
      }
      const patch = request.patch ?? {}
      if (patch.title !== undefined) entry.title = patch.title
      if (patch.prompt !== undefined) entry.prompt = patch.prompt
      if (patch.timing?.kind === 'daily') {
        entry.kind = 'daily'
        entry.time = withMillis(patch.timing.daily.time)
        entry.timeZone = canonicalZone(patch.timing.daily.time_zone)
      }
      if (patch.target) {
        entry.target = patch.target.kind === 'new_once'
          ? {
              kind: 'new_once',
              sessionId: entry.target?.sessionId ?? 'task-session-x',
              create: { ...(patch.target.create ?? {}) },
            }
          : clone(patch.target)
      }
      if (patch.active === true) entry.status = 'active'
      if (patch.active === false) entry.status = 'paused'
      entry.updatedAt = stamp()
      return clone(entry)
    },
  }
  return service
}

function ownTask(cwd, overrides = {}) {
  return {
    id: 'seed-task',
    kind: 'daily',
    time: '09:00:00.000',
    timeZone: 'UTC',
    title: buildReminderTitle(cwd),
    prompt: buildReminderPrompt(cwd),
    target: { kind: 'new_once', sessionId: 'seed-session', create: { cwd, agentPreset: 'learning' } },
    status: 'active',
    updatedAt: '2026-01-01T00:00:00.000Z',
    scheduledAt: '2026-01-02T06:00:00.000Z',
    ...overrides,
  }
}

async function seedLesson(cwd) {
  const dir = join(cwd, 'learning')
  await createLesson(dir, {
    id: 'a', schemaVersion: 2, topic: 'Урок A',
    nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: false }],
  })
  return dir
}

function routeCtx({ sessions, schedule, withGet = true }) {
  return {
    sessions: { list: () => sessions },
    ...(withGet ? { get: name => (name === 'schedule' ? schedule : undefined) } : {}),
  }
}

async function call(route, method, url, body) {
  let status
  let payload
  const request = body === undefined
    ? { method, url }
    : Object.assign(Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), { method, url })
  await route.handler(request, {
    writeHead: value => { status = value },
    end: text => { payload = JSON.parse(text) },
  })
  return { status, body: payload }
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

test('reminder title and prompt carry the marker, workspace key and Russian instructions', () => {
  assert.equal(normalizeReminderTime('09:30:15.500'), '09:30:15.500', 'формат каталога DSH HH:mm:ss.SSS')
  assert.equal(normalizeReminderTime('09:30:15.5'), '09:30:15.500')
  assert.equal(normalizeReminderTime('09:00:00.000'), '09:00')
  assert.equal(toScheduleTime('09:30:15.500'), '09:30:15.500')
  const long = 'E:\\very\\' + 'x'.repeat(200)
  const title = buildReminderTitle(long)
  assert.ok(title.length <= REMINDER_TITLE_LIMIT)
  assert.ok(title.includes(REMINDER_MARKER))
  assert.ok(title.includes(reminderWorkspaceKey(long)))
  const prompt = buildReminderPrompt(long)
  assert.ok(prompt.startsWith(reminderMarkerLine(long)))
  assert.match(prompt, /learn_lessons/)
  assert.match(prompt, /learn_graph/)
  assert.match(prompt, /1–3/)
  assert.match(prompt, /Не меняй данные без ответа ученика/)
  assert.ok(!prompt.includes('sk-'), 'промпт не содержит ключей')
  assert.notEqual(reminderWorkspaceKey('E:/a'), reminderWorkspaceKey('E:/b'))
  if (process.platform === 'win32') {
    assert.equal(reminderWorkspaceKey('E:/Work/A/'), reminderWorkspaceKey('e:\\work\\a'))
    assert.equal(isOwnReminder(ownTask('E:/Work/A'), 'e:\\work\\a'), true,
      'a Windows path matches case-insensitively only on Windows')
  }
  const entry = ownTask('E:/Work/A')
  assert.equal(isOwnReminder(entry, 'E:/Work/A'), true)
  assert.equal(isOwnReminder(entry, 'E:/Work/B'), false, 'чужая папка не совпадает по ключу')
  assert.equal(isOwnReminder({ ...entry, prompt: 'просто напоминание' }, 'E:/Work/A'), false)
  assert.equal(isOwnReminder({
    ...entry,
    target: { kind: 'new_once', create: { cwd: 'E:/Work/A', agentPreset: 'other' } },
  }, 'E:/Work/A'), false)
  assert.equal(isOwnReminder({ ...entry, target: { kind: 'new', create: { cwd: 'E:/Work/A', agentPreset: 'learning' } } }, 'E:/Work/A'), false)
})

test('reminder time and IANA time zone validation is strict', () => {
  assert.equal(normalizeReminderTime('09:30'), '09:30')
  assert.equal(normalizeReminderTime('09:30:00'), '09:30')
  assert.equal(normalizeReminderTime('09:30:15'), '09:30:15')
  for (const bad of ['9:30', '24:00', '09:60', '09:30:60', '', 'abc', null, 930, undefined]) {
    assert.equal(normalizeReminderTime(bad), null, `недопустимое время: ${String(bad)}`)
  }
  assert.equal(toScheduleTime('07:05'), '07:05:00')
  assert.equal(toScheduleTime('07:05:30'), '07:05:30')
  assert.equal(toScheduleTime('25:00'), null)
  assert.equal(isValidTimeZone('Europe/Moscow'), true)
  assert.equal(isValidTimeZone('UTC'), true)
  assert.equal(isValidTimeZone('Mars/Olympus'), false)
  assert.equal(isValidTimeZone(''), false)
  assert.equal(isValidTimeZone(42), false)
})

test('reminders are disabled by default and reading creates no files or tasks', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-default-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  assert.equal(await readRemindersConfig(dir), null)
  const service = fakeSchedule()
  const status = await remindersStatus({ cwd, dir, service, now: NOW })
  assert.equal(status.available, true)
  assert.equal(status.config, null)
  assert.equal(status.state, 'disabled')
  assert.equal(status.task, null)
  assert.equal(status.hasLessons, true)
  assert.equal(service.calls.create.length, 0)
  assert.equal(await exists(remindersFilePath(dir)), false, 'reminders.json не создаётся при чтении')
  assert.equal(remindersState({ available: false, config: null, task: null }), 'unavailable')
  assert.equal(remindersState({ available: true, config: { enabled: true }, task: null }), 'orphaned')
  assert.equal(remindersState({ available: true, config: { enabled: true }, task: { status: 'active' } }), 'active')
  assert.equal(remindersState({ available: true, config: { enabled: true }, task: { status: 'ended' } }), 'orphaned')
  assert.equal(remindersAvailable({ create() {}, catalog() {}, edit() {} }), true)
  assert.equal(remindersAvailable({ create() {} }), false)
})

test('enable creates one daily new_once learning task and repeated enable does not duplicate', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-enable-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const service = fakeSchedule()
  const result = await enableReminder(service, dir, {
    cwd, time: '08:15', timeZone: 'Europe/Moscow', now: NOW,
  })
  assert.equal(service.tasks.length, 1)
  const entry = service.tasks[0]
  assert.equal(entry.kind, 'daily')
  assert.equal(entry.time, '08:15:00.000')
  assert.equal(entry.timeZone, 'Europe/Moscow')
  assert.equal(entry.target.kind, 'new_once')
  assert.equal(entry.target.create.agentPreset, 'learning')
  assert.equal(entry.target.create.cwd, cwd)
  assert.ok(entry.prompt.includes(reminderMarkerLine(cwd)))
  assert.ok(entry.title.includes(REMINDER_MARKER))
  assert.equal(result.config.enabled, true)
  assert.equal(result.config.scheduleId, entry.id)
  assert.equal(result.task.id, entry.id)
  assert.equal(result.task.status, 'active')
  const config = await readRemindersConfig(dir)
  assert.equal(config.enabled, true)
  assert.equal(config.time, '08:15')
  assert.equal(config.timeZone, 'Europe/Moscow')
  assert.equal(config.scheduleId, entry.id)
  assert.equal(config.titleMarker, REMINDER_MARKER)
  assert.equal(config.updatedAt, NOW.toISOString())

  const updatedAt = entry.updatedAt
  const again = await enableReminder(service, dir, {
    cwd, time: '08:15', timeZone: 'Europe/Moscow', now: NOW,
  })
  assert.equal(service.calls.create.length, 1, 'повторное включение не создаёт дубль')
  assert.equal(service.calls.edit.length, 0, 'без изменений задание не правится')
  assert.equal(service.tasks.length, 1)
  assert.equal(service.tasks[0].id, entry.id)
  assert.equal(service.tasks[0].updatedAt, updatedAt)
  assert.equal(again.config.scheduleId, entry.id)
  assert.equal(again.task.id, entry.id)
})

test('changing time or zone edits the same task with expectedUpdatedAt and retries one conflict', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-edit-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const service = fakeSchedule()
  await enableReminder(service, dir, { cwd, time: '08:15', timeZone: 'Europe/Moscow', now: NOW })
  const entry = service.tasks[0]
  const firstUpdatedAt = entry.updatedAt
  await enableReminder(service, dir, { cwd, time: '07:00', timeZone: 'Asia/Tokyo', now: NOW })
  assert.equal(service.tasks.length, 1)
  assert.equal(service.calls.create.length, 1)
  assert.equal(service.tasks[0].id, entry.id)
  assert.equal(service.tasks[0].time, '07:00:00.000')
  assert.equal(service.tasks[0].timeZone, 'Asia/Tokyo')
  assert.equal(service.calls.edit.at(-1).id, entry.id)
  assert.equal(service.calls.edit.at(-1).expectedUpdatedAt, firstUpdatedAt)
  const config = await readRemindersConfig(dir)
  assert.equal(config.time, '07:00')
  assert.equal(config.timeZone, 'Asia/Tokyo')
  assert.equal(config.scheduleId, entry.id)

  // Зона канонизируется как в DSH: конфиг и задача согласованы, повторное сохранение без edit.
  const cwdZone = await mkdtemp(join(tmpdir(), 'dsh-reminders-zone-'))
  t.after(() => removeTemp(cwdZone))
  const dirZone = await seedLesson(cwdZone)
  const zoneService = fakeSchedule()
  const zoneResult = await enableReminder(zoneService, dirZone, {
    cwd: cwdZone, time: '09:30:15', timeZone: 'europe/moscow', now: NOW,
  })
  assert.equal(zoneResult.config.timeZone, 'Europe/Moscow')
  assert.equal(zoneResult.config.time, '09:30:15')
  assert.equal(zoneService.tasks[0].timeZone, 'Europe/Moscow')
  assert.equal(zoneService.tasks[0].time, '09:30:15.000')
  const zoneEdits = zoneService.calls.edit.length
  await enableReminder(zoneService, dirZone, { cwd: cwdZone, time: '09:30:15', timeZone: 'europe/moscow', now: NOW })
  assert.equal(zoneService.calls.edit.length, zoneEdits, 'каноническая зона и время с секундами не дают лишний edit')
  assert.equal(zoneService.calls.create.length, 1)

  // Конфликт: сервис один раз возвращает schedule_conflict и сдвигает updatedAt.
  const cwd2 = await mkdtemp(join(tmpdir(), 'dsh-reminders-conflict-'))
  t.after(() => removeTemp(cwd2))
  const dir2 = await seedLesson(cwd2)
  const conflicting = fakeSchedule({ conflictOnFirstEdit: true })
  await enableReminder(conflicting, dir2, { cwd: cwd2, time: '08:15', timeZone: 'Europe/Moscow', now: NOW })
  const before = conflicting.calls.edit.length
  await enableReminder(conflicting, dir2, { cwd: cwd2, time: '09:45', timeZone: 'Europe/Moscow', now: NOW })
  assert.equal(conflicting.tasks.length, 1, 'конфликт не создаёт дубль')
  assert.equal(conflicting.tasks[0].time, '09:45:00.000')
  assert.equal(conflicting.calls.edit.length - before, 2, 'одна повторная попытка после перечитывания')
  assert.notEqual(
    conflicting.calls.edit[before].expectedUpdatedAt,
    conflicting.calls.edit[before + 1].expectedUpdatedAt,
    'повтор идёт с перечитанным updatedAt',
  )

  // Постоянный конфликт — понятная ошибка 409, конфиг не меняется.
  const broken = fakeSchedule({ conflictAlways: true })
  const cwd3 = await mkdtemp(join(tmpdir(), 'dsh-reminders-conflict2-'))
  t.after(() => removeTemp(cwd3))
  const dir3 = await seedLesson(cwd3)
  await enableReminder(broken, dir3, { cwd: cwd3, time: '08:15', timeZone: 'Europe/Moscow', now: NOW })
  const configBefore = await readRemindersConfig(dir3)
  await assert.rejects(
    () => enableReminder(broken, dir3, { cwd: cwd3, time: '06:00', timeZone: 'Europe/Moscow', now: NOW }),
    error => error.status === 409 && error.code === 'conflict',
  )
  assert.deepEqual(await readRemindersConfig(dir3), configBefore)
  assert.equal(broken.tasks.length, 1)
})

test('lost config adopts an existing own task; foreign tasks and other folders are never matched', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-adopt-'))
  const other = await mkdtemp(join(tmpdir(), 'dsh-reminders-other-'))
  t.after(() => removeTemp(cwd))
  t.after(() => removeTemp(other))
  const dir = await seedLesson(cwd)
  const service = fakeSchedule()
  service.tasks.push(
    ownTask(cwd, { id: 'own-lost' }),
    ownTask(other, { id: 'own-other' }),
    { id: 'foreign', title: 'Напоминание: обучение', prompt: 'Пользовательская задача без маркера', target: { kind: 'new_once', create: { cwd, agentPreset: 'learning' } }, status: 'active', updatedAt: '2026-01-01T00:00:00.000Z' },
  )
  const result = await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  assert.equal(service.calls.create.length, 0, 'существующее своё задание усыновляется')
  assert.equal(result.config.scheduleId, 'own-lost')
  assert.equal(result.task.id, 'own-lost')
  assert.deepEqual(service.tasks.map(task => task.id).sort(), ['foreign', 'own-lost', 'own-other'])
  const ours = service.tasks.find(task => task.id === 'own-lost')
  assert.equal(ours.time, '09:00:00.000')
  assert.equal(ours.timeZone, 'UTC')

  const unknown = fakeSchedule()
  unknown.tasks.push({ ...ownTask(cwd, { id: 'lookalike' }), prompt: `${REMINDER_MARKER} workspace=deadbeef`, title: 'Похоже, но не наша папка' })
  const cwd2 = await mkdtemp(join(tmpdir(), 'dsh-reminders-lookalike-'))
  t.after(() => removeTemp(cwd2))
  const dir2 = await seedLesson(cwd2)
  await enableReminder(unknown, dir2, { cwd: cwd2, time: '09:00', timeZone: 'UTC', now: NOW })
  assert.equal(unknown.calls.create.length, 1, 'похожий маркер другой папки не усыновляется')
  assert.equal(unknown.tasks.length, 2)
  assert.ok(unknown.tasks.some(task => task.id === 'lookalike'))
})

test('duplicate own tasks are cleaned up only by marker', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-dup-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const service = fakeSchedule()
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  const keep = service.tasks[0].id
  service.tasks.push(
    ownTask(cwd, { id: 'dup-1', status: 'active' }),
    ownTask(cwd, { id: 'dup-ended', status: 'ended' }),
    { id: 'foreign', title: 'Моё', prompt: 'чужое', target: { kind: 'new_once', create: { cwd, agentPreset: 'learning' } }, status: 'active' },
  )
  assert.equal(isOwnReminder(service.tasks.find(task => task.id === 'dup-1'), cwd), true)
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  assert.deepEqual(service.tasks.map(task => task.id).sort(), ['foreign', keep].sort())
  assert.equal((await readRemindersConfig(dir)).scheduleId, keep)
})

test('ended task is recreated and paused own task is resumed', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-recreate-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const service = fakeSchedule()
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  const firstId = service.tasks[0].id
  service.tasks[0].status = 'ended'
  service.tasks[0].updatedAt = '2026-01-01T00:00:05.000Z'
  const recreated = await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  assert.equal(service.tasks.length, 1, 'завершённое своё задание заменяется одним новым')
  assert.notEqual(service.tasks[0].id, firstId)
  assert.equal(service.tasks[0].status, 'active')
  assert.equal(recreated.config.scheduleId, service.tasks[0].id)

  service.tasks[0].status = 'paused'
  service.tasks[0].updatedAt = '2026-01-01T00:00:07.000Z'
  const pausedStatus = await remindersStatus({ cwd, dir, service, now: NOW })
  assert.equal(pausedStatus.state, 'paused', 'пауза вне плагина видна честно, а не как «задача не найдена»')
  assert.equal(pausedStatus.task.status, 'paused')
  const createsBefore = service.calls.create.length
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  assert.equal(service.calls.create.length, createsBefore, 'задание на паузе возобновляется, а не пересоздаётся')
  assert.equal(service.tasks.length, 1)
  assert.equal(service.tasks[0].status, 'active')
  assert.equal(service.calls.edit.at(-1).patch.active, true)
})

test('disable deletes only own tasks, keeps foreign tasks and is idempotent', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-disable-'))
  const other = await mkdtemp(join(tmpdir(), 'dsh-reminders-disable-other-'))
  t.after(() => removeTemp(cwd))
  t.after(() => removeTemp(other))
  const dir = await seedLesson(cwd)
  const service = fakeSchedule()
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  const ownId = service.tasks[0].id
  service.tasks.push(
    { id: 'foreign', title: 'Пользовательская задача', prompt: 'не наша', target: { kind: 'new', create: { cwd } }, status: 'active' },
    ownTask(other, { id: 'own-other' }),
  )
  await disableReminder(service, dir, { cwd, now: NOW })
  assert.deepEqual(service.tasks.map(task => task.id).sort(), ['foreign', 'own-other'].sort())
  assert.ok(!service.tasks.some(task => task.id === ownId))
  const config = await readRemindersConfig(dir)
  assert.equal(config.enabled, false)
  assert.equal(config.scheduleId, null)
  assert.equal(config.time, '09:00')
  assert.equal(config.timeZone, 'UTC')

  const editsBefore = service.calls.edit.length
  await disableReminder(service, dir, { cwd, now: NOW })
  assert.equal(service.calls.edit.length, editsBefore, 'повторное выключение идемпотентно')
  assert.equal(service.tasks.length, 2)

  // Потерянный reminders.json: задание находится по маркеру и удаляется.
  await rm(remindersFilePath(dir))
  assert.equal(await readRemindersConfig(dir), null)
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  assert.equal(service.tasks.filter(task => isOwnReminder(task, cwd)).length, 1)
  await rm(remindersFilePath(dir))
  await disableReminder(service, dir, { cwd, now: NOW })
  assert.equal(service.tasks.filter(task => isOwnReminder(task, cwd)).length, 0)
  assert.equal(service.tasks.length, 2, 'чужие задачи остались')

  // Задание уже удалено вне плагина.
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  service.tasks.splice(service.tasks.findIndex(task => isOwnReminder(task, cwd)), 1)
  await disableReminder(service, dir, { cwd, now: NOW })
  assert.equal((await readRemindersConfig(dir)).enabled, false)
  assert.equal(service.tasks.length, 2)
})

test('disable cleans own tasks even when the folder is gone and leaves foreign tasks', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-gone-'))
  const service = fakeSchedule()
  const dir = await seedLesson(cwd)
  t.after(() => removeTemp(cwd))
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  service.tasks.push({
    id: 'foreign', title: 'Моё задание', prompt: 'не наше',
    target: { kind: 'new', create: { cwd } }, status: 'active',
  })
  await rm(cwd, { recursive: true, force: true })
  const result = await disableReminder(service, dir, { cwd, now: NOW })
  assert.deepEqual(result, { config: null, task: null })
  assert.equal(service.tasks.filter(task => isOwnReminder(task, cwd)).length, 0)
  assert.deepEqual(service.tasks.map(task => task.id), ['foreign'])
  assert.equal(await exists(cwd), false, 'недоступная папка не создаётся заново ради записи конфига')
})

test('enable and update fail cleanly without lessons or folder and never create tasks', async t => {
  const empty = await mkdtemp(join(tmpdir(), 'dsh-reminders-empty-'))
  t.after(() => removeTemp(empty))
  const dir = join(empty, 'learning')
  const service = fakeSchedule()
  await assert.rejects(
    () => enableReminder(service, dir, { cwd: empty, time: '09:00', timeZone: 'UTC', now: NOW }),
    error => error.status === 409 && error.code === 'lessons',
  )
  await assert.rejects(
    () => updateReminder(service, dir, { cwd: empty, time: '09:00', timeZone: 'UTC', now: NOW }),
    error => error.status === 409 && error.code === 'lessons',
  )
  assert.equal(service.calls.create.length, 0)
  assert.equal(service.calls.edit.length, 0)
  assert.equal(await exists(remindersFilePath(dir)), false)

  const withLesson = await mkdtemp(join(tmpdir(), 'dsh-reminders-disabled-update-'))
  t.after(() => removeTemp(withLesson))
  const dir2 = await seedLesson(withLesson)
  const service2 = fakeSchedule()
  const saved = await updateReminder(service2, dir2, { cwd: withLesson, time: '11:30', timeZone: 'Asia/Yekaterinburg', now: NOW })
  assert.equal(saved.config.enabled, false)
  assert.equal(saved.config.time, '11:30')
  assert.equal(saved.config.timeZone, 'Asia/Yekaterinburg')
  assert.equal(saved.config.scheduleId, null)
  assert.equal(service2.calls.create.length, 0, 'update выключенного напоминания не создаёт задание')
  assert.equal(service2.calls.edit.length, 0)

  const missing = join(tmpdir(), 'dsh-reminders-missing-' + Date.now())
  await assert.rejects(
    () => enableReminder(service, join(missing, 'learning'), { cwd: missing, time: '09:00', timeZone: 'UTC', now: NOW }),
    error => error.status === 409 && error.code === 'folder',
  )
  assert.equal(service.calls.create.length, 0)
  await assert.rejects(
    () => enableReminder(service, dir2, { cwd: withLesson, time: '99:99', timeZone: 'UTC', now: NOW }),
    error => error.status === 400 && error.code === 'time',
  )
  await assert.rejects(
    () => enableReminder(service, dir2, { cwd: withLesson, time: '09:00', timeZone: 'Mars/Olympus', now: NOW }),
    error => error.status === 400 && error.code === 'timezone',
  )
  assert.equal(service2.calls.create.length, 0)
})

test('config write failure compensates create and edit, corrupted config is reported', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-compensate-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const service = fakeSchedule()
  await assert.rejects(
    () => enableReminder(service, dir, {
      cwd, time: '09:00', timeZone: 'UTC', now: NOW,
      writeConfig: async () => { throw new Error('disk full') },
    }),
    error => error.status === 500 && error.code === 'save',
  )
  assert.equal(service.tasks.length, 0, 'созданное задание удалено при ошибке сохранения настроек')
  assert.equal(service.calls.create.length, 1)
  assert.equal(await exists(remindersFilePath(dir)), false)

  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  const taskId = service.tasks[0].id
  await assert.rejects(
    () => enableReminder(service, dir, {
      cwd, time: '05:45', timeZone: 'UTC', now: NOW,
      writeConfig: async () => { throw new Error('disk full') },
    }),
    error => error.status === 500 && error.code === 'save',
  )
  assert.equal(service.tasks.length, 1)
  assert.equal(service.tasks[0].id, taskId)
  assert.equal(service.tasks[0].time, '09:00:00.000', 'изменённое задание возвращено к прежнему времени')
  assert.equal(service.tasks[0].timeZone, 'UTC')
  assert.equal((await readRemindersConfig(dir)).time, '09:00')

  await writeFile(remindersFilePath(dir), '{битый', 'utf8')
  await assert.rejects(
    () => readRemindersConfig(dir),
    /Файл learning\/reminders\.json повреждён/,
  )
  const route = remindersRoute(routeCtx({ sessions: [{ id: 's1', header: { cwd } }], schedule: service }), {})
  const response = await call(route, 'GET', route.path + '?cwd=' + encodeURIComponent(cwd))
  assert.equal(response.status, 500)
  assert.equal(response.body.code, 'config')
  assert.match(response.body.error, /повреждён/)
})

test('enabling reminders migrates legacy lessons with backup before writing settings', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-legacy-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, topic: 'Старый урок', approved: true, nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: false }],
  })
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), false)
  const service = fakeSchedule()
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), true, 'ленивая миграция запущена при записи настроек')
  assert.equal(await exists(join(dir, 'lesson.json')), false)
  assert.equal((await listLessons(dir)).length, 1)
  assert.equal(service.tasks.length, 1)
  assert.equal((await readRemindersConfig(dir)).enabled, true)
  const backups = await readFile(join(dir, 'lessons', 'index.json'), 'utf8')
  assert.ok(backups.includes('migratedFrom'))
})

test('reminders route requires the schedule service and makes no file changes without it', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-503-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const snapshot = async () => JSON.stringify(await listLessons(dir))
  const before = await snapshot()
  const sessions = [{ id: 's1', header: { cwd } }]
  const noGet = remindersRoute(routeCtx({ sessions, withGet: false }), {})
  const missing = remindersRoute(routeCtx({ sessions, schedule: undefined }), {})
  const incomplete = remindersRoute(routeCtx({ sessions, schedule: { create() {} } }), {})
  for (const route of [noGet, missing, incomplete]) {
    const get = await call(route, 'GET', route.path + '?cwd=' + encodeURIComponent(cwd))
    assert.equal(get.status, 200)
    assert.equal(get.body.available, false)
    assert.equal(get.body.state, 'unavailable')
    assert.match(get.body.reason, /недоступн/i)
    for (const action of ['enable', 'update', 'disable']) {
      const post = await call(route, 'POST', route.path, { action, cwd, time: '09:00', timeZone: 'UTC' })
      assert.equal(post.status, 503, `POST ${action} без сервиса`)
      assert.equal(post.body.code, 'schedule')
    }
  }
  assert.equal(await exists(remindersFilePath(dir)), false, 'без сервиса файлы не меняются')
  assert.equal(await snapshot(), before)
})

test('reminders route validates methods, body, cwd and limits', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-route-'))
  t.after(() => removeTemp(cwd))
  await seedLesson(cwd)
  const schedule = fakeSchedule()
  const sessions = [{ id: 's1', header: { cwd } }, { id: 'relative', header: { cwd: 'relative/path' } }]
  const route = remindersRoute(routeCtx({ sessions, schedule }), {})
  assert.equal((await call(route, 'PUT', route.path)).status, 405)
  assert.equal((await call(route, 'GET', route.path)).status, 400)
  assert.equal((await call(route, 'GET', route.path + '?cwd=relative%2Fpath')).status, 400)
  assert.equal((await call(route, 'GET', route.path + '?cwd=' + encodeURIComponent(cwd + '-nope'))).status, 404)
  assert.equal((await call(route, 'POST', route.path)).status, 400, 'пустое тело')
  assert.equal((await call(route, 'POST', route.path, '{битый')).status, 400)
  assert.equal((await call(route, 'POST', route.path, [])).status, 400)
  assert.equal((await call(route, 'POST', route.path, { action: 'nope', cwd })).status, 400)
  assert.equal((await call(route, 'POST', route.path, { action: 'enable', cwd: 'relative/path' })).status, 400)
  assert.equal((await call(route, 'POST', route.path, { action: 'enable', cwd: cwd + '-nope' })).status, 404)
  const badTime = await call(route, 'POST', route.path, { action: 'enable', cwd, time: '25:00', timeZone: 'UTC' })
  assert.equal(badTime.status, 400)
  assert.equal(badTime.body.code, 'time')
  const badZone = await call(route, 'POST', route.path, { action: 'enable', cwd, time: '09:00', timeZone: 'Nowhere/Land' })
  assert.equal(badZone.status, 400)
  assert.equal(badZone.body.code, 'timezone')
  const badType = await call(route, 'POST', route.path, { action: 'enable', cwd, time: 900, timeZone: 'UTC' })
  assert.equal(badType.body.code, 'time')
  const badZoneType = await call(route, 'POST', route.path, { action: 'enable', cwd, time: '09:00', timeZone: 3 })
  assert.equal(badZoneType.body.code, 'timezone')
  const large = await call(route, 'POST', route.path, {
    action: 'enable', cwd, time: '09:00', timeZone: 'UTC', padding: 'x'.repeat(5000),
  })
  assert.equal(large.status, 413)
  assert.equal(schedule.calls.create.length, 0)
  assert.equal(schedule.calls.edit.length, 0)
})

test('reminders route serves status and enable/update/disable with allowed fields only', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-route-flow-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const schedule = fakeSchedule()
  const sessions = [{ id: 's1', header: { cwd } }]
  const route = remindersRoute(routeCtx({ sessions, schedule }), {})

  const initial = await call(route, 'GET', route.path + '?cwd=' + encodeURIComponent(cwd))
  assert.equal(initial.status, 200)
  assert.deepEqual(initial.body.workspace, { cwd, label: cwd.split(/[\\/]/).pop(), sessionId: 's1' })
  assert.equal(initial.body.available, true)
  assert.equal(initial.body.state, 'disabled')
  assert.equal(initial.body.config, null)
  assert.equal(initial.body.hasLessons, true)

  const enabled = await call(route, 'POST', route.path, {
    action: 'enable', cwd, time: '09:45', timeZone: 'Europe/Moscow',
  })
  assert.equal(enabled.status, 200)
  assert.equal(enabled.body.state, 'active')
  assert.equal(enabled.body.config.enabled, true)
  assert.equal(enabled.body.config.time, '09:45')
  assert.equal(enabled.body.config.timeZone, 'Europe/Moscow')
  assert.equal(enabled.body.task.id, schedule.tasks[0].id)
  assert.equal(enabled.body.task.status, 'active')
  assert.deepEqual(Object.keys(enabled.body.task).sort(),
    ['id', 'lastDelivery', 'scheduledAt', 'status', 'updatedAt'])
  assert.ok(!JSON.stringify(enabled.body).includes('prompt'), 'ответ не отдаёт промпт и служебные поля задачи')

  const readBack = await call(route, 'GET', route.path + '?cwd=' + encodeURIComponent(cwd))
  assert.equal(readBack.body.state, 'active')
  assert.equal(readBack.body.task.id, schedule.tasks[0].id)

  const updated = await call(route, 'POST', route.path, {
    action: 'update', cwd, time: '10:00', timeZone: 'Asia/Yekaterinburg',
  })
  assert.equal(updated.status, 200)
  assert.equal(schedule.tasks.length, 1)
  assert.equal(schedule.tasks[0].time, '10:00:00.000')
  assert.equal(schedule.tasks[0].timeZone, 'Asia/Yekaterinburg')
  assert.equal(updated.body.config.scheduleId, schedule.tasks[0].id)

  const disabled = await call(route, 'POST', route.path, { action: 'disable', cwd })
  assert.equal(disabled.status, 200)
  assert.equal(disabled.body.state, 'disabled')
  assert.equal(disabled.body.config.enabled, false)
  assert.equal(disabled.body.config.scheduleId, null)
  assert.equal(disabled.body.task, null)
  assert.equal(schedule.tasks.length, 0)

  // Повторное включение без времени/зоны берёт последние сохранённые настройки.
  const reenabled = await call(route, 'POST', route.path, { action: 'enable', cwd })
  assert.equal(reenabled.status, 200)
  assert.equal(reenabled.body.config.time, '10:00')
  assert.equal(reenabled.body.config.timeZone, 'Asia/Yekaterinburg')
  assert.equal(schedule.tasks.length, 1)

  // Задание исчезло вне плагина — статус честно «orphaned», а не «включено».
  schedule.tasks.splice(0)
  const orphaned = await call(route, 'GET', route.path + '?cwd=' + encodeURIComponent(cwd))
  assert.equal(orphaned.status, 200)
  assert.equal(orphaned.body.state, 'orphaned')
  assert.equal(orphaned.body.task, null)
  assert.equal(orphaned.body.config.enabled, true)

  const repaired = await call(route, 'POST', route.path, { action: 'update', cwd })
  assert.equal(repaired.status, 200)
  assert.equal(repaired.body.state, 'active')
  assert.equal(schedule.tasks.length, 1)
  assert.equal((await readRemindersConfig(dir)).scheduleId, schedule.tasks[0].id)
})

test('reminder summary exposes only allowed fields and tolerates broken entries', () => {
  assert.equal(reminderSummary(null), null)
  assert.equal(reminderSummary({}), null)
  assert.deepEqual(reminderSummary({
    id: 't1', status: 'active', updatedAt: '2026-01-01T00:00:00.000Z', scheduledAt: '2026-01-02T00:00:00.000Z',
    prompt: 'секрет', title: 'секрет', target: { kind: 'new_once', create: { cwd: 'C:/x' } },
    lastDelivery: { scheduledAt: '2026-01-01T01:00:00.000Z', deliveredAt: '2026-01-01T01:00:01.000Z', messageId: 'm1', targetSessionId: 's' },
  }), {
    id: 't1', status: 'active', updatedAt: '2026-01-01T00:00:00.000Z', scheduledAt: '2026-01-02T00:00:00.000Z',
    lastDelivery: { scheduledAt: '2026-01-01T01:00:00.000Z', deliveredAt: '2026-01-01T01:00:01.000Z' },
  })
  assert.deepEqual(reminderSummary({ id: 't2' }), {
    id: 't2', status: 'unknown', updatedAt: null, scheduledAt: null, lastDelivery: null,
  })
})

test('a delivered task (target rewritten to session) stays owned and is not duplicated or abandoned', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-delivered-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const service = fakeSchedule()
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  const taskId = service.tasks[0].id
  service.deliver(taskId)
  assert.equal(service.tasks[0].target.kind, 'session', 'DSH переписывает target после первой доставки')
  assert.ok(service.tasks[0].lastDelivery)
  const status = await remindersStatus({ cwd, dir, service, now: NOW })
  assert.equal(status.state, 'active')
  assert.equal(status.task.id, taskId)
  assert.equal(status.task.lastDelivery.deliveredAt, service.tasks[0].lastDelivery.deliveredAt)
  const createsBefore = service.calls.create.length
  const editsBefore = service.calls.edit.length
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  assert.equal(service.calls.create.length, createsBefore, 'после доставки задание не пересоздаётся')
  assert.equal(service.calls.edit.length, editsBefore, 'время каталога HH:mm:ss.SSS совпадает — лишнего edit нет')
  assert.equal(service.tasks.length, 1)
  assert.equal(service.tasks[0].target.kind, 'session', 'target session не перепривязывается к новой сессии')
  await disableReminder(service, dir, { cwd, now: NOW })
  assert.equal(service.tasks.length, 0, 'доставленное задание удаляется как своё')
  assert.equal((await readRemindersConfig(dir)).enabled, false)
})

test('schedule service failures are reported honestly and do not corrupt settings', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-failures-'))
  t.after(() => removeTemp(cwd))
  const dir = await seedLesson(cwd)
  const failingCreate = fakeSchedule({ failCreate: true })
  await assert.rejects(
    () => enableReminder(failingCreate, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW }),
    error => error.status === 500 && error.code === 'schedule',
  )
  assert.equal(failingCreate.tasks.length, 0)
  assert.equal(await exists(remindersFilePath(dir)), false)

  const options = {}
  const service = fakeSchedule(options)
  await enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'UTC', now: NOW })
  const configBefore = await readRemindersConfig(dir)
  options.failEdit = true
  await assert.rejects(
    () => enableReminder(service, dir, { cwd, time: '05:00', timeZone: 'UTC', now: NOW }),
    error => error.status === 500 && error.code === 'schedule',
  )
  assert.deepEqual(await readRemindersConfig(dir), configBefore)
  assert.equal(service.tasks[0].time, '09:00:00.000')
  options.failEdit = false
  options.failCatalog = true
  const status = await remindersStatus({ cwd, dir, service, now: NOW })
  assert.equal(status.state, 'error', 'сбой чтения каталога — не «задача не найдена»')
  assert.equal(status.task, null)
  assert.match(status.reason, /расписание/)
  const route = remindersRoute(routeCtx({ sessions: [{ id: 's1', header: { cwd } }], schedule: service }), {})
  const response = await call(route, 'GET', route.path + '?cwd=' + encodeURIComponent(cwd))
  assert.equal(response.status, 200)
  assert.equal(response.body.state, 'error')
  assert.match(response.body.reason, /расписание/)
  options.failCatalog = false
  const ok = await remindersStatus({ cwd, dir, service, now: NOW })
  assert.equal(ok.state, 'active')
  assert.equal(ok.task.id, service.tasks[0].id)
})

test('rejected reminder settings do not migrate legacy lessons; disable migrates when it writes', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-reminders-legacy-reject-'))
  t.after(() => removeTemp(cwd))
  const dir = join(cwd, 'learning')
  await saveLesson(dir, {
    schemaVersion: 2, topic: 'Legacy', nodes: [{ id: 'n1', title: 'Шаг', needs: [], done: false }],
  })
  const service = fakeSchedule()
  await assert.rejects(
    () => enableReminder(service, dir, { cwd, time: '25:00', timeZone: 'UTC', now: NOW }),
    error => error.status === 400 && error.code === 'time',
  )
  await assert.rejects(
    () => enableReminder(service, dir, { cwd, time: '09:00', timeZone: 'Bad/Zone', now: NOW }),
    error => error.status === 400 && error.code === 'timezone',
  )
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), false, 'отклонённый запрос не запускает миграцию')
  assert.equal(await exists(join(dir, 'lesson.json')), true)
  assert.equal(await exists(remindersFilePath(dir)), false)
  assert.equal(service.calls.create.length, 0)

  // Отключение с сохранённым конфигом — изменяющее действие и завершает миграцию.
  await writeFile(remindersFilePath(dir), JSON.stringify({
    schemaVersion: 1, enabled: true, time: '09:00', timeZone: 'UTC',
    scheduleId: 'own-task', titleMarker: REMINDER_MARKER, updatedAt: NOW.toISOString(),
  }), 'utf8')
  service.tasks.push(ownTask(cwd, { id: 'own-task' }))
  await disableReminder(service, dir, { cwd, now: NOW })
  assert.equal(await exists(join(dir, 'lessons', 'index.json')), true, 'запись настроек завершает миграцию')
  assert.equal(await exists(join(dir, 'lesson.json')), false)
  assert.equal(await exists(join(dir, 'backups')), true)
  assert.equal(service.tasks.length, 0)
  assert.equal((await readRemindersConfig(dir)).enabled, false)
})
