import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../lib/index.js'
import { normalizeCwd } from '../lib/workspace.js'

function host() {
  const routes = new Map()
  const listeners = new Map()
  const disposers = []
  const child = {
    sessions: { list: () => [] },
    webServer: {
      register(route) {
        assert.equal(routes.has(route.path), false, 'duplicate route ' + route.path)
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
    on(name, listener) {
      listeners.set(name, listener)
      return () => { listeners.delete(name) }
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  apply({
    inject(deps, callback) {
      if (deps[0] === 'webServer') {
        assert.deepEqual(deps, ['webServer', 'sessions'])
        callback(child)
      } else {
        assert.deepEqual(deps, ['tools'])
      }
    },
  }, {})
  return {
    routes, listeners,
    emit(name, ...args) {
      const listener = listeners.get(name)
      if (listener) listener(...args)
    },
    dispose() {
      for (const dispose of [...disposers].reverse()) dispose()
    },
  }
}

function openStream(route) {
  const closeHandlers = []
  const res = {
    status: null,
    headers: null,
    body: '',
    writes: 0,
    ended: false,
    writeHead(status, headers) { this.status = status; this.headers = headers },
    write(chunk) { this.body += String(chunk); this.writes++; return true },
    end(chunk) { if (chunk !== undefined) this.body += String(chunk); this.ended = true },
    on(event, listener) { if (event === 'close') closeHandlers.push(listener) },
  }
  const req = {
    method: 'GET',
    url: route.path,
  }
  route.handler(req, res)
  return { req, res, disconnect() { for (const listener of closeHandlers) listener() } }
}

test('events route streams only learn_* tool results with a live session and no call arguments', () => {
  const h = host()
  const route = h.routes.get('/plugins/dsh-learning/events')
  assert.ok(route, 'events route is registered')
  assert.equal(route.kind, 'exact')
  const { res } = openStream(route)
  assert.equal(res.status, 200)
  assert.match(res.headers['content-type'], /^text\/event-stream/)
  assert.equal(res.headers['cache-control'], 'no-store')

  h.emit('tools/result', {
    name: 'learn_check',
    arguments: { correct: 'ТАЙНЫЙ_ПРАВИЛЬНЫЙ_ОТВЕТ', explanation: 'ТАЙНОЕ_ПОЯСНЕНИЕ' },
    agent: { id: 'session-1' },
  }, { isError: false })
  h.emit('tools/result', { name: 'read', arguments: {}, agent: { id: 'session-1' } }, {})
  h.emit('tools/result', { name: 'learn_save', arguments: {}, agent: undefined }, {})
  const frames = res.body.split('\n\n').filter(Boolean)
  assert.deepEqual(frames, ['data: {"sessionId":"session-1","tool":"learn_check"}'])
  h.dispose()
})

test('events route rejects non-GET and releases clients, route and listener on unload', () => {
  const h = host()
  const route = h.routes.get('/plugins/dsh-learning/events')
  let status, headers, body
  route.handler({ method: 'POST', url: route.path }, {
    writeHead(s, h) { status = s; headers = h },
    end(text) { body = JSON.parse(text) },
    write() { throw new Error('must not write a stream for POST') },
  })
  assert.equal(status, 405)
  assert.equal(headers['cache-control'], 'no-store')
  assert.deepEqual(body, { error: 'Метод не поддерживается' })

  const first = openStream(route)
  const second = openStream(route)
  first.disconnect()
  h.emit('tools/result', { name: 'learn_check', arguments: {}, agent: { id: 'session-1' } }, {})
  assert.equal(first.res.writes, 0)
  assert.equal(second.res.writes, 1)

  h.dispose()
  assert.equal(second.res.ended, true)
  assert.equal(h.routes.has(route.path), false)
  assert.equal(h.listeners.has('tools/result'), false)
  h.emit('tools/result', { name: 'learn_check', arguments: {}, agent: { id: 'session-1' } }, {})
  assert.equal(second.res.writes, 1)
})

test('schedule changes are published as frames and the reminders route is registered', () => {
  const h = host()
  assert.ok(h.routes.get('/plugins/dsh-learning/reminders'), 'reminders route is registered')
  assert.equal(typeof h.listeners.get('schedule/changed'), 'function')
  const route = h.routes.get('/plugins/dsh-learning/events')
  const { res } = openStream(route)
  h.emit('schedule/changed')
  assert.deepEqual(res.body.split('\n\n').filter(Boolean), ['data: {"type":"schedule"}'])
  h.dispose()
  assert.equal(h.listeners.has('schedule/changed'), false)
  assert.equal(res.ended, true)
})

test('events add normalized cwd when the session has one and keep old frames otherwise', () => {
  const h = host()
  const route = h.routes.get('/plugins/dsh-learning/events')
  const { res } = openStream(route)
  const cwd = join(tmpdir(), 'Dsh-Cwd', 'Project')
  h.emit('tools/result', { name: 'learn_save', agent: { id: 'session-1', session: { header: { cwd } } } }, {})
  h.emit('tools/result', { name: 'learn_check', agent: { id: 'session-1', session: { header: { cwd } } } }, {})
  h.emit('tools/result', { name: 'learn_check', agent: { id: 'session-2' } }, {})
  h.emit('tools/result', { name: 'learn_check', agent: { id: 'session-3', session: { header: { cwd: 123 } } } }, {})
  h.emit('tools/result', { name: 'learn_check', agent: { id: 'session-4', session: { header: { cwd: '' } } } }, {})
  const events = res.body.split('\n\n').filter(Boolean).map(frame => JSON.parse(frame.slice('data: '.length)))
  assert.deepEqual(events[0], { sessionId: 'session-1', tool: 'learn_save', cwd: normalizeCwd(cwd) })
  assert.deepEqual(events[1], { sessionId: 'session-1', tool: 'learn_check', cwd: normalizeCwd(cwd) })
  assert.deepEqual(events[2], { sessionId: 'session-2', tool: 'learn_check' })
  assert.deepEqual(events[3], { sessionId: 'session-3', tool: 'learn_check' })
  assert.deepEqual(events[4], { sessionId: 'session-4', tool: 'learn_check' })
  if (process.platform === 'win32') {
    assert.equal(normalizeCwd(cwd), resolve(cwd).toLowerCase(), 'на Windows путь приводится к нижнему регистру')
  }
  assert.equal(normalizeCwd(cwd + sep), normalizeCwd(cwd))
  h.dispose()
})
