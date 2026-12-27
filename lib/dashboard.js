import { basename, isAbsolute, resolve } from 'node:path'
import { loadLesson, readLines, reviewSchedule } from './store.js'

export async function dashboardData(cwd, dataDir = 'learning', now = new Date()) {
  const dir = isAbsolute(dataDir) ? dataDir : resolve(cwd, dataDir)
  const [lesson, propositions, chains, practice, attempts] = await Promise.all([
    loadLesson(dir), readLines(dir, 'propositions.jsonl'), readLines(dir, 'chains.jsonl'),
    readLines(dir, 'practice.jsonl'), readLines(dir, 'attempts.jsonl'),
  ])
  const schedule = reviewSchedule(practice)
  const problems = new Map(attempts.map(a => [a.attempt, a.problem]))
  return {
    lesson: lesson && { topic: lesson.topic, goal: lesson.goal, approved: lesson.approved,
      saved: lesson.saved, nodes: (lesson.nodes ?? []).map(({ id, title, needs, done, debt }) => ({ id, title, needs, done, debt })) },
    propositions: propositions.map(p => ({ ...p, review: schedule[p.id] ?? null })),
    chains, practice: [...practice].reverse().map(p => ({ ...p, problem: problems.get(p.attempt) })),
    attempts: [...attempts].reverse(),
    due: propositions.filter(p => !schedule[p.id] || Date.parse(schedule[p.id].due) <= now.getTime()).map(p => p.id),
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
      if (req.method !== 'GET') return send(405, { error: 'Метод не поддерживается' })
      try {
        const id = new URL(req.url, 'http://localhost').searchParams.get('session')
        const sessions = ctx.sessions.list().filter(s => typeof s.header.cwd === 'string' && isAbsolute(s.header.cwd))
        if (!id) {
          const seen = new Set()
          const workspaces = sessions.filter(s => !seen.has(s.header.cwd) && seen.add(s.header.cwd))
            .map(s => ({ id: s.id, label: basename(s.header.cwd) || s.header.cwd }))
          return send(200, { workspaces })
        }
        const session = sessions.find(s => s.id === id)
        if (!session) return send(404, { error: 'Рабочая сессия не найдена' })
        return send(200, await dashboardData(session.header.cwd, config?.dataDir ?? 'learning'))
      } catch (error) {
        return send(500, { error: error.message })
      }
    },
  }
}
