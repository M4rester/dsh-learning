/**
 * Чистые функции аналитики для страницы «Обучение».
 * Ничего не читают и не пишут: получают уже прочитанные строки журналов, урок и `sources`.
 * `confidence: null` в попытках означает «не указано» и не трактуется как 0 или 50:
 * срок повторения считается штатным `nextReview` в store.js.
 */
export const PERIODS = ['7', '30', '90', 'all']
export const DEFAULT_PERIOD = '30'
const DAY_MS = 86400000

/** Возвращает нормализованный период или null для неизвестного значения. */
export function normalizePeriod(period) {
  if (period === undefined || period === null || period === '') return DEFAULT_PERIOD
  const value = String(period)
  return PERIODS.includes(value) ? value : null
}

export function periodStart(period, now = new Date()) {
  const value = normalizePeriod(period) ?? DEFAULT_PERIOD
  return value === 'all' ? null : new Date(now.getTime() - Number(value) * DAY_MS)
}

/** Время записи в миллисекундах или null, если значение не является датой. */
export const timeOf = (value) => {
  const time = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(time) ? time : null
}

/** Запись в периоде: для `all` — любая, для 7/30/90 — не раньше начала окна и не позже `now`. */
export function inPeriod(at, period, now = new Date()) {
  const value = normalizePeriod(period)
  if (value === null) return false
  if (value === 'all') return true
  const time = timeOf(at)
  if (time === null) return false
  return time >= periodStart(value, now).getTime() && time <= now.getTime()
}

const compareAt = (a, b, direction) => {
  const x = timeOf(a?.at)
  const y = timeOf(b?.at)
  if (x === null && y === null) return 0
  if (x === null) return 1
  if (y === null) return -1
  return direction * (x - y)
}

/** Сортировка по `at`: невалидные даты всегда в конце. */
export const compareByAt = (a, b) => compareAt(a, b, 1)
export const compareByAtDesc = (a, b) => compareAt(a, b, -1)

/**
 * Охват «вся папка» — только отсутствие урока (null/undefined). Строка 'all' здесь
 * обычный id урока; псевдо-значение «все» из URL резолвит dashboard до вызова аналитики.
 */
export function isAllScope(lessonId) {
  return lessonId === undefined || lessonId === null
}

/** Локальные границы текущих суток (для групп «Просрочено/Сегодня/Предстоящие»). */
export function localDayRange(now = new Date()) {
  const start = new Date(now)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { start, end }
}

/**
 * Идеи, к которым относится попытка практики.
 * Явное `lesson` — источник истины. Для старых записей без него урок выводится через
 * `targets -> sources` только если все цели разрешаются в один урок; иначе запись
 * относится лишь к режиму «все уроки» (пустой массив).
 */
export function lessonIdsForPractice(entry, sources = []) {
  if (typeof entry?.lesson === 'string' && entry.lesson !== '') return [entry.lesson]
  const targets = Array.isArray(entry?.targets) ? entry.targets : []
  if (targets.length === 0) return []
  const rows = Array.isArray(sources) ? sources : []
  const ids = new Set()
  for (const target of targets) {
    let found = false
    for (const source of rows) {
      if (source?.proposition === target && typeof source.lesson === 'string' && source.lesson !== '') {
        ids.add(source.lesson)
        found = true
      }
    }
    if (!found) return []
  }
  return ids.size === 1 ? [...ids] : []
}

/** Утверждения выбранного урока; без урока (null/undefined) — все. */
export function propositionsForLesson(propositions, lessonId) {
  const rows = Array.isArray(propositions) ? propositions : []
  if (isAllScope(lessonId)) return rows
  return rows.filter(row => Array.isArray(row?.lessonIds) && row.lessonIds.includes(lessonId))
}

function practiceInScope(practice, sources, lessonId) {
  const rows = (Array.isArray(practice) ? practice : []).filter(row => row && typeof row === 'object')
  if (isAllScope(lessonId)) return rows
  return rows.filter(entry => lessonIdsForPractice(entry, sources).includes(lessonId))
}

/**
 * Статус знания по D3: только реальная история практики и срок повторения.
 * `history` — записи practice по идее; `review` — последний срок из `reviewSchedule`.
 */
export function knowledgeStatus(history, review, now = new Date()) {
  const rows = Array.isArray(history) ? [...history].sort(compareByAt) : []
  if (rows.length === 0) return 'unchecked'
  const last = rows[rows.length - 1]
  const due = review?.due === undefined || review?.due === null ? null : timeOf(review.due)
  if (last?.solved === true && due !== null && due > now.getTime()) return 'learned'
  return 'review'
}

/** Счётчики статусов для уже обогащённых утверждений (с полем `status`). */
export function statusCounts(propositions) {
  const counts = { learned: 0, review: 0, unchecked: 0, total: 0 }
  for (const row of Array.isArray(propositions) ? propositions : []) {
    if (row?.status === 'learned') counts.learned++
    else if (row?.status === 'review') counts.review++
    else if (row?.status === 'unchecked') counts.unchecked++
  }
  counts.total = counts.learned + counts.review + counts.unchecked
  return counts
}

/** Итоги периода по реальным записям practice в выбранном охвате. */
export function periodStats(practice, {
  lessonId = null, period = DEFAULT_PERIOD, now = new Date(), sources = [],
} = {}) {
  const value = normalizePeriod(period)
  if (value === null) throw new Error(`Недопустимый период: ${period}`)
  const entries = practiceInScope(practice, sources, lessonId)
    .filter(entry => inPeriod(entry?.at, value, now))
  const attempts = entries.length
  const successes = entries.filter(entry => entry.solved === true).length
  const errors = entries.filter(entry => entry.solved === false).length
  const start = periodStart(value, now)
  return {
    period: value,
    from: start ? start.toISOString() : null,
    to: now.toISOString(),
    attempts,
    successes,
    errors,
    successRate: attempts > 0 ? successes / attempts : null,
  }
}

/** Ошибки, сгруппированные по идее; попадают только неуспешные практики. */
export function errorsByIdea(practice, propositions = [], sources = [], {
  lessonId = null, period = DEFAULT_PERIOD, now = new Date(),
} = {}) {
  const value = normalizePeriod(period)
  if (value === null) throw new Error(`Недопустимый период: ${period}`)
  const props = new Map((Array.isArray(propositions) ? propositions : []).map(row => [row.id, row]))
  const groups = new Map()
  for (const entry of practiceInScope(practice, sources, lessonId)) {
    if (entry?.solved !== false) continue
    if (!inPeriod(entry.at, value, now)) continue
    for (const target of Array.isArray(entry.targets) ? entry.targets : []) {
      const prop = props.get(target)
      const group = groups.get(target) ?? {
        id: target,
        text: prop?.text ?? null,
        lessonIds: Array.isArray(prop?.lessonIds) ? prop.lessonIds : [],
        errors: 0,
        last: null,
      }
      group.errors++
      const previous = group.last
      const entryTime = timeOf(entry.at)
      const previousTime = previous ? timeOf(previous.at) : null
      if (!previous || (entryTime !== null && (previousTime === null || entryTime > previousTime))) {
        group.last = {
          at: entry.at ?? null,
          attempt: entry.attempt ?? null,
          problem: entry.problem ?? null,
          confidence: entry.confidence ?? null,
          hints: entry.hints ?? null,
        }
      }
      groups.set(target, group)
    }
  }
  return [...groups.values()].sort((a, b) =>
    b.errors - a.errors
    || compareByAtDesc({ at: a.last?.at }, { at: b.last?.at })
    || String(a.id).localeCompare(String(b.id)))
}

/** Сводка по попыткам: одно событие на attempt, одинаковые поля для dashboard и истории. */
export function indexAttempts(attempts = []) {
  const map = new Map()
  for (const row of Array.isArray(attempts) ? attempts : []) {
    if (!row || typeof row !== 'object' || typeof row.attempt !== 'string' || !row.attempt) continue
    const info = map.get(row.attempt) ?? { problem: null, hints: 0, answered: false, at: null, lesson: undefined }
    if (typeof row.problem === 'string' && row.problem && info.problem === null) info.problem = row.problem
    if (row.hint) info.hints++
    if (row.answered === true) info.answered = true
    const currentTime = timeOf(info.at)
    const rowTime = timeOf(row.at)
    if (info.at === null || (rowTime !== null && (currentTime === null || rowTime > currentTime))) {
      info.at = row.at ?? null
    }
    if (info.lesson === undefined && typeof row.lesson === 'string') info.lesson = row.lesson
    map.set(row.attempt, info)
  }
  return map
}

/**
 * История для раздела «История»: практики и незавершённые попытки.
 * Результаты: success / error / waiting (ответ есть, оценки нет) / unfinished (ответа нет).
 */
export function historyRows(practice, attempts = [], propositions = [], sources = [], {
  lessonId = null, period = DEFAULT_PERIOD, result = 'all', now = new Date(),
} = {}) {
  const value = normalizePeriod(period)
  if (value === null) throw new Error(`Недопустимый период: ${period}`)
  const practiceRows = Array.isArray(practice) ? practice : []
  const props = new Map((Array.isArray(propositions) ? propositions : []).map(row => [row.id, row]))
  const attemptInfo = indexAttempts(attempts)
  const graded = new Set(practiceRows.map(entry => entry?.attempt).filter(value => typeof value === 'string'))
  const scope = (lessonIds) => isAllScope(lessonId) || lessonIds.includes(lessonId)
  const rows = []
  for (const entry of practiceRows) {
    if (!entry || typeof entry !== 'object') continue
    if (!inPeriod(entry?.at, value, now)) continue
    const lessonIds = lessonIdsForPractice(entry, sources)
    if (!scope(lessonIds)) continue
    rows.push({
      kind: 'practice',
      at: entry.at ?? null,
      attempt: entry.attempt ?? null,
      problem: entry.problem ?? attemptInfo.get(entry.attempt)?.problem ?? null,
      result: entry.solved === true ? 'success' : 'error',
      solved: entry.solved === true,
      confidence: entry.confidence ?? null,
      hints: entry.hints ?? null,
      targets: Array.isArray(entry.targets) ? entry.targets : [],
      ideas: (Array.isArray(entry.targets) ? entry.targets : []).map(id => ({ id, text: props.get(id)?.text ?? null })),
      lessonIds,
    })
  }
  for (const [attempt, info] of attemptInfo) {
    if (graded.has(attempt)) continue
    if (info.answered === false && !info.problem) continue
    if (!inPeriod(info.at, value, now)) continue
    const lessonIds = lessonIdsForPractice({ lesson: info.lesson }, sources)
    if (!scope(lessonIds)) continue
    rows.push({
      kind: 'attempt',
      at: info.at,
      attempt,
      problem: info.problem,
      result: info.answered ? 'waiting' : 'unfinished',
      solved: null,
      confidence: null,
      hints: info.hints,
      targets: [],
      ideas: [],
      lessonIds,
    })
  }
  const filtered = result === undefined || result === null || result === 'all'
    ? rows : rows.filter(row => row.result === result)
  return filtered.sort(compareByAtDesc)
}

/**
 * Очередь повторений по D3: наступивший срок группируется по локальным суткам.
 * «Изучено» с будущим сроком может попасть в «Сегодня»/«Предстоящие» — это срок, а не статус.
 */
export function reviewGroups(propositions, { now = new Date() } = {}) {
  const { start, end } = localDayRange(now)
  const groups = { overdue: [], today: [], upcoming: [], unscheduled: [], unchecked: [] }
  for (const row of Array.isArray(propositions) ? propositions : []) {
    if (row?.status === 'unchecked') {
      groups.unchecked.push(row)
      continue
    }
    const due = timeOf(row?.review?.due)
    if (due === null) groups.unscheduled.push(row)
    else if (due < start.getTime()) groups.overdue.push(row)
    else if (due < end.getTime()) groups.today.push(row)
    else groups.upcoming.push(row)
  }
  const byDue = (a, b) => compareByAt({ at: a?.review?.due }, { at: b?.review?.due })
  groups.overdue.sort(byDue)
  groups.today.sort(byDue)
  groups.upcoming.sort(byDue)
  groups.unscheduled.sort((a, b) => String(a?.id).localeCompare(String(b?.id)))
  groups.unchecked.sort((a, b) => String(a?.id).localeCompare(String(b?.id)))
  return groups
}

/**
 * Сводка для обзора: шаги плана урока (отдельная шкала), статусы графа и практика за период.
 * Пустые значения не подменяются нулями как «реальными данными»: successRate/progressPercent = null.
 */
export function lessonSummary({
  lesson = null, propositions = [], practice = [], sources = [], period = DEFAULT_PERIOD, now = new Date(),
} = {}) {
  const value = normalizePeriod(period)
  if (value === null) throw new Error(`Недопустимый период: ${period}`)
  const nodes = Array.isArray(lesson?.nodes) ? lesson.nodes : []
  const nodesDone = nodes.filter(node => node?.done).length
  const scope = lesson?.id === undefined || lesson?.id === null
    ? (Array.isArray(propositions) ? propositions : [])
    : propositionsForLesson(propositions, lesson.id)
  const counts = statusCounts(scope)
  const stats = periodStats(practice, { lessonId: lesson?.id ?? null, period: value, now, sources })
  return {
    scope: lesson?.id === undefined || lesson?.id === null ? 'all' : 'lesson',
    lessonId: lesson?.id ?? null,
    period: value,
    nodesDone,
    nodesTotal: nodes.length,
    progressPercent: nodes.length > 0 ? Math.round(nodesDone / nodes.length * 100) : null,
    propositionCount: scope.length,
    learnedCount: counts.learned,
    reviewCount: counts.review,
    uncheckedCount: counts.unchecked,
    attempts: stats.attempts,
    errors: stats.errors,
    successes: stats.successes,
    successRate: stats.successRate,
    from: stats.from,
    to: stats.to,
  }
}
