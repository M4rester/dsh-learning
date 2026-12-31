import { isAbsolute, resolve } from 'node:path'
import { loadLesson, loadLessonForSession, listLessons, readLines, reviewSchedule, isLessonId, normalize } from './store.js'
import { readIndex, resolveLessonId, LEGACY_LESSON_ID } from './lessons.js'
import {
  compareByAt, errorsByIdea, historyRows, indexAttempts, knowledgeStatus, lessonIdsForPractice, lessonSummary,
  normalizePeriod, propositionsForLesson, reviewGroups, statusCounts, timeOf,
} from './analytics.js'
import { isValidCwd, sameCwd, workspaceLabel, workspaceList } from './workspace.js'

function httpError(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

function lessonForPage(lesson, id) {
  const probes = Array.isArray(lesson.probes) ? lesson.probes : []
  const nodes = Array.isArray(lesson.nodes) ? lesson.nodes : []
  return {
    id,
    topic: lesson.topic ?? null,
    goal: lesson.goal ?? null,
    approved: Boolean(lesson.approved),
    saved: Boolean(lesson.saved),
    createdAt: typeof lesson.createdAt === 'string' ? lesson.createdAt : null,
    updatedAt: typeof lesson.updatedAt === 'string' ? lesson.updatedAt : null,
    nodes: nodes.map(node => {
      const title = typeof node?.title === 'string' ? node.title : ''
      return {
        id: node?.id,
        title,
        needs: Array.isArray(node?.needs) ? node.needs : [],
        done: Boolean(node?.done),
        debt: Number.isFinite(node?.debt) ? node.debt : 0,
        needGoal: Boolean(node?.needGoal),
        needsReexplain: Boolean(node?.needsReexplain),
        predicted: Boolean(node?.predicted),
        goalVerified: Boolean(node?.goalVerified),
        askedCount: Array.isArray(node?.asked) ? node.asked.length : 0,
        pending: node?.pending ?? null,
        probes: probes.filter(probe => typeof probe?.skill === 'string' && normalize(probe.skill) === normalize(title)),
      }
    }),
    probes,
    recap: typeof lesson.recap === 'string' ? lesson.recap : null,
  }
}

/** Связь попытки/практики с уроком и обогащение утверждений статусами (T05, D3). */
export function buildAnalytics({ propositions = [], sources = [], practice = [], attempts = [], now = new Date() } = {}) {
  const attemptInfo = indexAttempts(attempts)
  // Битые строки практики (не объект, без валидной даты) не должны ронять всю страницу.
  const practiceClean = (Array.isArray(practice) ? practice : [])
    .filter(entry => entry && typeof entry === 'object' && timeOf(entry.at) !== null)
    .map(entry => ({
      ...entry,
      targets: Array.isArray(entry.targets) ? entry.targets.filter(target => typeof target === 'string') : [],
    }))
    .sort(compareByAt)
  const sourcesByProp = new Map()
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source || typeof source.proposition !== 'string' || typeof source.lesson !== 'string' || !source.lesson) continue
    const list = sourcesByProp.get(source.proposition) ?? []
    if (!list.includes(source.lesson)) list.push(source.lesson)
    sourcesByProp.set(source.proposition, list)
  }
  const practiceByProp = new Map()
  for (const entry of practiceClean) {
    for (const target of new Set(entry.targets)) {
      const list = practiceByProp.get(target) ?? []
      list.push(entry)
      practiceByProp.set(target, list)
    }
  }
  const schedule = reviewSchedule(practiceClean)
  const enriched = (Array.isArray(propositions) ? propositions : []).map(p => {
    const ids = []
    const add = id => { if (typeof id === 'string' && id && !ids.includes(id)) ids.push(id) }
    add(p?.source?.lesson)
    for (const id of sourcesByProp.get(p?.id) ?? []) add(id)
    const history = [...(practiceByProp.get(p?.id) ?? [])].sort(compareByAt)
    const review = schedule[p?.id] ?? null
    const last = history.at(-1) ?? null
    return {
      ...p,
      lessonIds: ids,
      status: knowledgeStatus(history, review, now),
      review,
      practiceCount: history.length,
      errorCount: history.filter(entry => entry?.solved === false).length,
      lastPractice: last ? {
        at: last.at ?? null,
        attempt: last.attempt ?? null,
        solved: last.solved === true,
        confidence: last.confidence ?? null,
        hints: last.hints ?? null,
        problem: attemptInfo.get(last.attempt)?.problem ?? null,
      } : null,
    }
  })
  const practiceRows = [...practiceClean].reverse().map(entry => ({
    ...entry,
    problem: attemptInfo.get(entry.attempt)?.problem ?? entry.problem ?? null,
    lessonIds: lessonIdsForPractice(entry, sources),
  }))
  return { schedule, enriched, practiceRows }
}

/**
 * Данные страницы для одной рабочей папки. Сырые журналы папки возвращаются целиком,
 * чтобы переключение урока/графа не требовало лишних запросов; `summary`, `statusCounts`
 * и `reviewQueue` считаются для выбранного урока (или всей папки при `lesson: 'all'`).
 * `due` сохраняет старую семантику learn_graph.
 */
export async function dashboardData(cwd, dataDir = 'learning', now = new Date(), options = {}) {
  const dir = isAbsolute(dataDir) ? dataDir : resolve(cwd, dataDir)
  const { sessionId, lessonId, period } = options ?? {}
  const periodValue = normalizePeriod(period)
  if (periodValue === null) throw httpError(400, 'period', `Недопустимый период: ${period}`)
  if (lessonId !== undefined && lessonId !== null && lessonId !== '' && lessonId !== 'all' && !isLessonId(lessonId)) {
    throw httpError(400, 'lesson', `Недопустимый id урока: ${lessonId}`)
  }
  const [lessons, index, propositions, chains, sources, practice, attempts] = await Promise.all([
    listLessons(dir), readIndex(dir), readLines(dir, 'propositions.jsonl'), readLines(dir, 'chains.jsonl'),
    readLines(dir, 'sources.jsonl'), readLines(dir, 'practice.jsonl'), readLines(dir, 'attempts.jsonl'),
  ])
  // Идентификатор урока имеет приоритет над псевдо-значением «все уроки».
  const allScope = lessonId === 'all' && !lessons.some(item => item.id === 'all')
  let lesson = null
  let activeLessonId = null
  if (index && lessons.length > 0) {
    activeLessonId = resolveLessonId(index, { sessionId: sessionId ?? null })
  } else {
    activeLessonId = lessons[0]?.id ?? null
  }
  const defaultLessonId = index ? (index.defaultLessonId ?? lessons[0]?.id ?? null) : (lessons[0]?.id ?? null)
  let scopeId = null
  if (allScope) {
    lesson = null
  } else if (lessonId !== undefined && lessonId !== null && lessonId !== '') {
    if (!lessons.some(item => item.id === lessonId)) throw httpError(404, 'lesson', 'Урок не найден')
    scopeId = lessonId
    lesson = await loadLesson(dir, lessonId)
  } else {
    lesson = sessionId !== undefined && sessionId !== null
      ? await loadLessonForSession(dir, sessionId)
      : await loadLesson(dir)
    if (lesson) {
      scopeId = isLessonId(lesson.id) ? lesson.id : (lessons[0]?.id ?? LEGACY_LESSON_ID)
    }
  }
  const { schedule, enriched, practiceRows } = buildAnalytics({ propositions, sources, practice, attempts, now })
  const scopePropositions = allScope || scopeId === null
    ? enriched : propositionsForLesson(enriched, scopeId)
  const summary = lessonSummary({
    lesson: allScope || lesson === null ? null : { ...lesson, id: scopeId },
    propositions: enriched, practice: practiceRows, sources, period: periodValue, now,
  })
  const groups = reviewGroups(scopePropositions, { now })
  const reviewQueue = {
    overdue: groups.overdue.map(row => row.id),
    today: groups.today.map(row => row.id),
    upcoming: groups.upcoming.map(row => row.id),
    unscheduled: groups.unscheduled.map(row => row.id),
    unchecked: groups.unchecked.map(row => row.id),
  }
  const due = enriched
    .filter(p => !schedule[p.id] || Date.parse(schedule[p.id].due) <= now.getTime())
    .map(p => p.id)
  return {
    version: 2,
    now: now.toISOString(),
    workspace: { cwd, label: workspaceLabel(cwd), sessionId: sessionId ?? null },
    lessons: lessons.map(item => ({ ...item, createdAt: item.createdAt ?? null, updatedAt: item.updatedAt ?? null })),
    defaultLessonId,
    activeLessonId,
    lesson: lesson ? lessonForPage(lesson, scopeId) : null,
    propositions: enriched,
    chains,
    sources,
    practice: practiceRows,
    attempts: [...attempts].reverse(),
    summary,
    statusCounts: statusCounts(scopePropositions),
    reviewQueue,
    due,
    errorsByIdea: errorsByIdea(practiceRows, enriched, sources, { lessonId: scopeId, period: periodValue, now }),
    history: historyRows(practiceRows, attempts, enriched, sources, { lessonId: scopeId, period: periodValue, now }),
  }
}

export function dashboardRoute(ctx, config) {
  return {
    kind: 'exact', path: '/plugins/dsh-learning/dashboard',
    async handler(req, res) {
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      if (req.method !== 'GET') return send(405, { error: 'Метод не поддерживается', code: 'method' })
      try {
        const params = new URL(req.url, 'http://localhost').searchParams
        const sessions = (ctx.sessions?.list?.() ?? [])
          .filter(session => typeof session?.header?.cwd === 'string' && isAbsolute(session.header.cwd))
        if (!params.has('cwd') && !params.has('session')) {
          return send(200, { workspaces: workspaceList(sessions) })
        }
        let session
        if (params.has('cwd')) {
          const cwd = params.get('cwd')
          if (!isValidCwd(cwd)) return send(400, { error: 'Недопустимая рабочая папка', code: 'cwd' })
          session = sessions.find(item => sameCwd(item.header.cwd, cwd))
          if (!session) return send(404, { error: 'Рабочая папка не найдена среди открытых сессий', code: 'cwd' })
        } else {
          const id = params.get('session')
          if (!id) return send(400, { error: 'Не указана сессия', code: 'session' })
          session = sessions.find(item => item.id === id)
          if (!session) return send(404, { error: 'Рабочая сессия не найдена', code: 'session' })
        }
        const periodParam = params.get('period')
        const period = normalizePeriod(periodParam)
        if (period === null) return send(400, { error: 'Недопустимый период', code: 'period' })
        const lessonId = params.get('lesson') || undefined
        const data = await dashboardData(session.header.cwd, config?.dataDir ?? 'learning', new Date(), {
          sessionId: session.id, lessonId, period,
        })
        data.workspace = {
          cwd: session.header.cwd,
          label: workspaceLabel(session.header.cwd),
          sessionId: session.id,
        }
        return send(200, data)
      } catch (error) {
        if (error?.status) return send(error.status, { error: error.message, code: error.code })
        return send(500, { error: 'Не удалось загрузить данные обучения', code: 'read' })
      }
    },
  }
}
