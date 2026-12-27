import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient } from '../test-helpers/client.js'

test('graph response parser returns SVG and distinct messages for every failure code', async () => {
  const client = await loadClient()
  assert.deepEqual(client.graphLoadResult(200, { svg: '<svg></svg>' }), { ok: true, svg: '<svg></svg>' })
  const messages = ['missing', 'invalid', 'unsafe', 'too-large', 'session']
    .map(code => client.graphLoadResult(404, { code }).message)
  assert.ok(messages.every(message => typeof message === 'string' && message.length > 0))
  assert.equal(new Set(messages).size, messages.length)
  assert.equal(client.graphLoadResult(500, { error: 'EACCES C:\\secret', code: 'read' }).message,
    'Не удалось прочитать файл графа.')
  assert.equal(client.graphLoadResult(500, { error: 'EACCES C:\\secret' }).message, 'Не удалось загрузить граф.')
  assert.equal(client.graphLoadResult(500, null).message, 'Не удалось загрузить граф.')
})

test('graph viewport clamps zoom, keeps the pointer point fixed and pans/resets', async () => {
  const client = await loadClient()
  assert.deepEqual(client.resetGraphView(), { scale: 1, x: 0, y: 0 })
  assert.deepEqual(client.panGraphView({ scale: 1.5, x: 10, y: -5 }, 30, 8), {
    scale: 1.5, x: 40, y: 3,
  })
  const before = { scale: 1, x: 0, y: 0 }
  const after = client.zoomGraphAt(before, 2, 100, 50)
  assert.deepEqual(after, { scale: 2, x: -100, y: -50 })
  assert.equal((100 - after.x) / after.scale, (100 - before.x) / before.scale)
  assert.equal((50 - after.y) / after.scale, (50 - before.y) / before.scale)
  assert.deepEqual(client.zoomGraphAt({ scale: 4, x: 0, y: 0 }, 2, 100, 50), {
    scale: 4, x: 0, y: 0,
  })
  assert.deepEqual(client.zoomGraphAt({ scale: 0.25, x: 10, y: 20 }, 0.5, 100, 100), {
    scale: 0.25, x: 10, y: 20,
  })
  assert.equal(client.graphViewTransform({ scale: 2, x: -100, y: -50 }), 'translate(-100px, -50px) scale(2)')
})

test('client registers the graph tab type and body only through the optional sidebar service', async () => {
  const client = await loadClient()
  const types = []
  const registrations = []
  const injections = []
  const previousEventSource = globalThis.EventSource
  globalThis.EventSource = undefined
  const sidebar = {
    effect(fn) { return fn() },
    sidebarRightTabs: {
      register(definition) {
        types.push(definition)
        return () => {}
      },
    },
    slots: {
      inject(name, fn) { fn() },
      register(spec, component) {
        registrations.push({ spec, component })
        return () => {}
      },
    },
  }
  try {
    client.apply({
      effect(fn) { return fn() },
      slots: {
        inject(name, fn) { fn() },
        register() { return () => {} },
      },
      inject(deps, callback) {
        injections.push(deps)
        if (deps.includes('sidebarRightTabs')) callback(sidebar)
      },
    })
  } finally {
    if (previousEventSource === undefined) delete globalThis.EventSource
    else globalThis.EventSource = previousEventSource
  }
  assert.ok(injections.some(deps => deps.length === 1 && deps[0] === 'sidebarRightTabs'))
  assert.equal(types.length, 1)
  assert.equal(typeof types[0].id, 'string')
  assert.equal(typeof types[0].kind, 'string')
  assert.equal(types[0].title(), 'Граф знаний')
  assert.equal(types[0].guide.length, 1)
  assert.equal(types[0].guide[0].title(), 'Граф знаний')
  const body = registrations.find(item => item.spec.name === 'sidebar.right.pane.tab')
  assert.ok(body, 'tab body is registered')
  assert.equal(body.spec.key, types[0].id)
  assert.equal(typeof body.component, 'function')
})
