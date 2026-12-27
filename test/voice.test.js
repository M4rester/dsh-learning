import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

function browser() {
  class Element {
    constructor(tag) {
      this.tag = tag
      this.style = {}
      this.children = []
      this.listeners = {}
      this.offsetWidth = 160
      this.offsetHeight = 24
      this.isConnected = true
    }
    append(...children) {
      if (this.tag === 'select' && !this.children.length) this.value = children[0]?.value
      this.children.push(...children)
    }
    setAttribute() {}
    addEventListener(name, fn) { this.listeners[name] = fn }
    removeEventListener(name) { delete this.listeners[name] }
    getBoundingClientRect() { return { left: 10, top: 100, right: 410, bottom: 140, width: 400, height: 40 } }
    remove() { this.isConnected = false }
  }
  class TextArea extends Element {
    constructor() { super('textarea'); this._value = ''; this.selectionStart = 0; this.selectionEnd = 0; this.inputs = 0 }
    get value() { return this._value }
    set value(value) { this._value = value }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end }
    dispatchEvent(event) { if (event.type === 'input') this.inputs++ }
    focus() { document.activeElement = this }
  }
  const field = new TextArea()
  const document = {
    body: new Element('body'), activeElement: null,
    createElement: tag => new Element(tag), querySelectorAll: () => [field],
    addEventListener() {}, removeEventListener() {},
  }
  let module, frames = [], recorder
  const calls = []
  const window = {
    innerWidth: 800, innerHeight: 600, addEventListener() {}, removeEventListener() {},
    __ModuleLoader__: { load: value => { module = value } },
  }
  class Observer { observe() {} disconnect() {} }
  class InputEvent { constructor(type) { this.type = type } }
  class Recorder {
    constructor(stream) { recorder = this; this.stream = stream; this.state = 'inactive' }
    start() { this.state = 'recording' }
    stop() { this.state = 'inactive'; return this.onstop() }
  }
  class Audio {
    async decodeAudioData() { return { duration: 0.001 } }
    createBufferSource() { return { connect() {}, start() {} } }
    async startRendering() { return { getChannelData: () => new Float32Array(16) } }
    async close() {}
  }
  const stream = { getTracks: () => [{ stop() {} }] }
  const fetch = async (url) => {
    calls.push(url)
    return { ok: true, json: async () => url.includes('transcribe') ? { text: 'мир' } : { state: 'ready' } }
  }
  runInNewContext(source, {
    window, document, HTMLTextAreaElement: TextArea, MutationObserver: Observer, Event: InputEvent,
    Option: class extends Element { constructor(label, value) { super('option'); this.value = value } },
    navigator: { mediaDevices: { getUserMedia: async () => stream } }, fetch,
    MediaRecorder: Recorder, AudioContext: Audio, OfflineAudioContext: Audio,
    Blob: class { async arrayBuffer() { return new ArrayBuffer(8) } },
    setTimeout, clearTimeout,
    requestAnimationFrame: fn => { frames.push(fn); return frames.length },
    cancelAnimationFrame() {},
  })
  const flush = () => { const pending = frames; frames = []; for (const fn of pending) fn() }
  const plugin = module.factory(() => ({ createElement() {} }))
  const dispose = plugin.apply({ slots: { inject() {} } })
  flush()
  const panel = document.body.children[0]
  return { field, panel, calls, recorder: () => recorder, flush, dispose }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('диктовка записывает, распознаёт на сервере и вставляет текст без отправки ответа', async () => {
  const env = browser()
  const [button, language, status] = env.panel.children
  assert.equal(env.panel.style.display, 'flex')
  assert.equal(language.children.length, 3)
  env.field.value = 'Привет'
  env.field.setSelectionRange(6, 6)
  button.listeners.click()
  await settle()
  assert.equal(env.recorder().state, 'recording')
  await env.recorder().stop()
  assert.equal(env.field.value, 'Привет мир')
  assert.equal(env.field.inputs, 1)
  assert.match(env.calls.at(-1), /transcribe\?lang=ru/)
  assert.equal(status.textContent, 'Проверьте текст')
  env.dispose()
  assert.equal(env.panel.isConnected, false)
})
