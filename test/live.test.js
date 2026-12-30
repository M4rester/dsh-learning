import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, fakeTimers, fakeEventSource } from '../test-helpers/client.js'

test('live channel keeps one EventSource, debounces a burst and filters subscribers by session', async () => {
  const client = await loadClient()
  const timers = fakeTimers()
  const { sources, EventSource } = fakeEventSource()
  const live = client.createLiveUpdates({ EventSource, ...timers, debounceMs: 250 })
  assert.equal(sources.length, 1)
  assert.equal(sources[0].url, '/plugins/dsh-learning/events')

  const all = []
  const first = []
  const second = []
  live.subscribe(update => all.push(update))
  live.subscribeSession('session-1', update => first.push(update))
  live.subscribeSession('session-2', update => second.push(update))
  assert.equal(sources.length, 1, 'subscribers share the page connection')

  const source = sources[0]
  source.message(JSON.stringify({ sessionId: 'session-1', tool: 'learn_check' }))
  source.message(JSON.stringify({ sessionId: 'session-1', tool: 'learn_save' }))
  source.message(JSON.stringify({ sessionId: 'session-2', tool: 'learn_problem' }))
  source.message('не json')
  assert.equal(timers.size, 1)
  assert.deepEqual(timers.delays(), [250])
  assert.equal(all.length, 0)
  timers.fire()
  assert.deepEqual(all, [{
    manualRefresh: false,
    events: [
      { sessionId: 'session-1', tool: 'learn_check' },
      { sessionId: 'session-1', tool: 'learn_save' },
      { sessionId: 'session-2', tool: 'learn_problem' },
    ],
  }])
  assert.equal(first.length, 1)
  assert.equal(second.length, 1)

  live.refresh()
  assert.equal(timers.size, 1)
  timers.fire()
  assert.deepEqual(all[1], { manualRefresh: true, events: [] })
  assert.equal(first.length, 2)
  assert.equal(second.length, 2)
  live.close()
})

test('live channel closes its source, timer and subscribers on dispose', async () => {
  const client = await loadClient()
  const timers = fakeTimers()
  const { sources, EventSource } = fakeEventSource()
  const live = client.createLiveUpdates({ EventSource, ...timers, debounceMs: 250 })
  const updates = []
  live.subscribe(update => updates.push(update))
  sources[0].message(JSON.stringify({ sessionId: 'session-1', tool: 'learn_check' }))
  assert.equal(timers.size, 1)

  live.close()
  assert.equal(sources[0].closed, true)
  assert.equal(timers.size, 0)
  sources[0].message(JSON.stringify({ sessionId: 'session-1', tool: 'learn_save' }))
  live.refresh()
  assert.equal(timers.size, 0)
  assert.equal(updates.length, 0)
})

test('live channel keeps manual refresh working when EventSource is unavailable', async () => {
  const client = await loadClient()
  const timers = fakeTimers()
  class BrokenEventSource { constructor() { throw new Error('нет соединения') } }
  const live = client.createLiveUpdates({ EventSource: BrokenEventSource, ...timers })
  const updates = []
  live.subscribe(update => updates.push(update))
  live.refresh()
  assert.equal(timers.size, 1)
  timers.fire()
  assert.deepEqual(updates, [{ manualRefresh: true, events: [] }])
  live.close()
})

test('live channel resets the debounce window on every event of a continuous series', async () => {
  const client = await loadClient()
  const timers = fakeTimers()
  const { sources, EventSource } = fakeEventSource()
  const live = client.createLiveUpdates({ EventSource, ...timers, debounceMs: 250 })
  const updates = []
  live.subscribeSession('session-1', update => updates.push(update))
  const source = sources[0]
  source.message(JSON.stringify({ sessionId: 'session-1', tool: 'learn_check' }))
  timers.advance(200)
  source.message(JSON.stringify({ sessionId: 'session-1', tool: 'learn_save' }))
  timers.advance(200)
  assert.equal(updates.length, 0, 'the second event must move the debounce deadline')
  assert.equal(timers.size, 1)
  timers.advance(50)
  assert.equal(updates.length, 1)
  assert.deepEqual(updates[0], {
    manualRefresh: false,
    events: [
      { sessionId: 'session-1', tool: 'learn_check' },
      { sessionId: 'session-1', tool: 'learn_save' },
    ],
  })
  live.close()
})

test('client plugin owns one live channel and closes it with EventSource and timer on dispose', async () => {
  const client = await loadClient()
  const timers = fakeTimers()
  const { sources, EventSource } = fakeEventSource()
  const previous = {
    EventSource: globalThis.EventSource,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  }
  globalThis.EventSource = EventSource
  globalThis.setTimeout = timers.setTimeout
  globalThis.clearTimeout = timers.clearTimeout
  const disposers = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    slots: {
      inject(name, fn) { fn() },
      register() { return () => {} },
    },
    inject() {},
  }
  try {
    client.apply(ctx)
    assert.equal(sources.length, 1)
    sources[0].message(JSON.stringify({ sessionId: 'session-1', tool: 'learn_check' }))
    assert.equal(timers.size, 1)
  } finally {
    if (previous.EventSource === undefined) delete globalThis.EventSource
    else globalThis.EventSource = previous.EventSource
    globalThis.setTimeout = previous.setTimeout
    globalThis.clearTimeout = previous.clearTimeout
  }
  for (const dispose of [...disposers].reverse()) dispose()
  assert.equal(sources[0].closed, true)
  assert.equal(timers.size, 0)
})

test('live channel filters workspace subscribers by normalized cwd and keeps session subscriptions', async () => {
  const client = await loadClient()
  const timers = fakeTimers()
  const { sources, EventSource } = fakeEventSource()
  const live = client.createLiveUpdates({ EventSource, ...timers, debounceMs: 250 })
  const source = sources[0]
  const project = []
  const other = []
  const session = []
  live.subscribeWorkspace('/Work/Project', update => project.push(update))
  live.subscribeWorkspace('/work/other', update => other.push(update))
  live.subscribeSession('session-1', update => session.push(update))

  source.message(JSON.stringify({ sessionId: 'session-1', tool: 'learn_check', cwd: '/Work/Project/' }))
  assert.equal(timers.size, 1)
  timers.fire()
  assert.equal(project.length, 1)
  assert.equal(other.length, 0)
  assert.equal(session.length, 1)
  assert.deepEqual(project[0].events.map(event => event.sessionId), ['session-1'])

  source.message(JSON.stringify({ sessionId: 'session-2', tool: 'learn_save', cwd: '/work/project' }))
  timers.fire()
  assert.equal(project.length, 2)
  assert.equal(other.length, 0)
  assert.equal(session.length, 1, 'чужая сессия не уведомляет подписчика session-1')

  source.message(JSON.stringify({ sessionId: 'session-3', tool: 'learn_problem', cwd: '/work/other' }))
  timers.fire()
  assert.equal(project.length, 2)
  assert.equal(other.length, 1)
  assert.deepEqual(other[0].events.map(event => event.sessionId), ['session-3'])

  source.message(JSON.stringify({ sessionId: 'session-4', tool: 'learn_problem' }))
  timers.fire()
  assert.equal(project.length, 2, 'событие без cwd не попадает в подписку по папке')
  assert.equal(other.length, 1)
  assert.equal(session.length, 1)

  live.refresh()
  timers.fire()
  assert.equal(project.length, 3)
  assert.equal(other.length, 2)
  assert.equal(session.length, 2)
  assert.deepEqual(project[2], { manualRefresh: true, events: [] })

  const empty = []
  live.subscribeWorkspace('', update => empty.push(update))
  source.message(JSON.stringify({ sessionId: 'session-5', tool: 'learn_check', cwd: '/x' }))
  timers.fire()
  assert.equal(empty.length, 0, 'пустой cwd не совпадает с событиями')
  const windows = []
  live.subscribeWorkspace('C:\\Work\\Project\\', update => windows.push(update))
  source.message(JSON.stringify({ sessionId: 'session-6', tool: 'learn_check', cwd: 'c:/work/project' }))
  timers.fire()
  assert.equal(windows.length, 1, 'прямые и обратные слеши и регистр не мешают подписке')
  live.close()
})

test('live channel reports schedule changes to workspace subscribers and not to session subscribers', async () => {
  const client = await loadClient()
  const timers = fakeTimers()
  const { sources, EventSource } = fakeEventSource()
  const live = client.createLiveUpdates({ EventSource, ...timers, debounceMs: 250 })
  const source = sources[0]
  const project = []
  const session = []
  live.subscribeWorkspace('/Work/Project', update => project.push(update))
  live.subscribeSession('session-1', update => session.push(update))
  source.message(JSON.stringify({ type: 'schedule' }))
  assert.equal(timers.size, 1)
  timers.fire()
  assert.equal(project.length, 1)
  assert.deepEqual(project[0], { manualRefresh: false, events: [{ type: 'schedule' }] })
  assert.equal(session.length, 0, 'смена расписания не привязана к сессии')
  source.message(JSON.stringify({ type: 'schedule', sessionId: 'session-1', tool: 'learn_check' }))
  timers.fire()
  assert.equal(project.length, 2)
  assert.equal(session.length, 0)
  source.message(JSON.stringify({ type: 'other' }))
  assert.equal(timers.size, 0, 'неизвестные события без sessionId/tool игнорируются')
  live.close()
})
