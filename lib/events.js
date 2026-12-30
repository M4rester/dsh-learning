import { normalizeCwd } from './workspace.js'

export function toolResultEvent(exec) {
  if (typeof exec?.name !== 'string' || !exec.name.startsWith('learn_')) return null
  const sessionId = exec.agent?.id
  if (typeof sessionId !== 'string' || !sessionId) return null
  const event = { sessionId, tool: exec.name }
  const cwd = exec.agent?.session?.header?.cwd
  if (typeof cwd === 'string' && cwd) event.cwd = normalizeCwd(cwd)
  return event
}

/** Событие смены расписания: подписчики страницы перечитывают статус напоминаний. */
export function scheduleChangedEvent() {
  return { type: 'schedule' }
}

export function eventsRoute() {
  const clients = new Set()
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }
  const drop = res => { clients.delete(res) }
  return {
    route: {
      kind: 'exact', path: '/plugins/dsh-learning/events',
      handler(req, res) {
        if (req.method !== 'GET') return send(res, 405, { error: 'Метод не поддерживается' })
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          'connection': 'keep-alive',
        })
        res.flushHeaders?.()
        clients.add(res)
        res.on?.('close', () => drop(res))
      },
    },
    publish(event) {
      const frame = `data: ${JSON.stringify(event)}\n\n`
      for (const res of [...clients]) {
        try {
          res.write(frame)
        } catch {
          clients.delete(res)
        }
      }
    },
    close() {
      for (const res of [...clients]) {
        try {
          res.end()
        } catch {
          // Соединение уже закрыто клиентом.
        }
      }
      clients.clear()
    },
  }
}
