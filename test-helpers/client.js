import { readFile } from 'node:fs/promises'

let sequence = 0

// Загружает браузерный бандл как DSH: регистрирует фабрику и подменяет только React.
export async function loadClient() {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let registration
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window')
  const previous = globalThis.window
  globalThis.window = { __ModuleLoader__: { load(module) { registration = module } } }
  try {
    const code = source + `\n// test load ${++sequence}`
    await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  } finally {
    if (hadWindow) globalThis.window = previous
    else delete globalThis.window
  }
  if (!registration) throw new Error('client bundle did not register a module')
  const React = {
    createElement: () => null,
    useState: value => [value, () => {}],
    useEffect: () => {},
  }
  return registration.factory(name => {
    if (name === 'react') return React
    throw new Error('unexpected client require: ' + name)
  })
}

export function fakeTimers() {
  let nextId = 1
  let now = 0
  const pending = new Map()
  const dueBy = target => {
    let found
    for (const entry of pending) {
      if (entry[1].at <= target && (!found || entry[1].at < found[1].at)) found = entry
    }
    return found
  }
  return {
    setTimeout(fn, ms) {
      const id = nextId++
      pending.set(id, { fn, ms, at: now + ms })
      return id
    },
    clearTimeout(id) { pending.delete(id) },
    fire() {
      const entries = [...pending.entries()].sort((a, b) => a[1].at - b[1].at)
      pending.clear()
      for (const [, timer] of entries) timer.fn()
    },
    advance(ms) {
      const target = now + ms
      for (let due = dueBy(target); due; due = dueBy(target)) {
        pending.delete(due[0])
        now = due[1].at
        due[1].fn()
      }
      now = target
    },
    get size() { return pending.size },
    get time() { return now },
    delays() { return [...pending.values()].map(timer => timer.ms) },
  }
}

export function fakeEventSource() {
  const sources = []
  class FakeEventSource {
    constructor(url) {
      this.url = url
      this.closed = false
      sources.push(this)
    }
    close() { this.closed = true }
    message(data) { this.onmessage?.({ data }) }
  }
  return { sources, EventSource: FakeEventSource }
}
