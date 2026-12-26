import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

function browser(supported) {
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
  let speech, module, frames = []
  class Recognition {
    constructor() { speech = this }
    start() { this.onstart() }
    stop() { this.stopping = true }
    abort() { this.aborted = true }
  }
  const window = {
    innerWidth: 800, innerHeight: 600, addEventListener() {}, removeEventListener() {},
    __ModuleLoader__: { load: value => { module = value } },
    ...(supported && { SpeechRecognition: Recognition }),
  }
  class Observer { observe() {} disconnect() {} }
  class InputEvent { constructor(type) { this.type = type } }
  runInNewContext(source, {
    window, document, navigator: { language: 'ru-RU' }, HTMLTextAreaElement: TextArea,
    MutationObserver: Observer, Event: InputEvent,
    requestAnimationFrame: fn => { frames.push(fn); return frames.length },
    cancelAnimationFrame() {},
  })
  const flush = () => { const pending = frames; frames = []; for (const fn of pending) fn() }
  const plugin = module.factory(() => ({ createElement() {} }))
  const dispose = plugin.apply({ slots: { inject() {} } })
  flush()
  const panel = document.body.children[0]
  return { field, panel, speech: () => speech, flush, dispose, document }
}

test('диктовка вставляет окончательный текст в поле и не отправляет ответ', () => {
  const env = browser(true)
  const [button, language, status] = env.panel.children
  assert.equal(env.panel.style.display, 'flex')
  assert.equal(language.children.length, 5)
  env.field.value = 'Привет'
  env.field.setSelectionRange(6, 6)
  button.listeners.click()
  const speech = env.speech()
  assert.equal(speech.lang, 'ru-RU')
  assert.equal(status.textContent, 'Слушаю…')
  speech.onresult({ resultIndex: 0, results: [{ 0: { transcript: 'мир' }, isFinal: true }] })
  assert.equal(env.field.value, 'Привет мир')
  assert.equal(env.field.inputs, 1)
  button.listeners.click()
  assert.equal(speech.stopping, true)
  speech.onresult({ resultIndex: 0, results: [{ 0: { transcript: 'снова' }, isFinal: true }] })
  speech.onend()
  assert.equal(env.field.value, 'Привет мир снова')
  assert.equal(button.disabled, false)
  env.dispose()
  assert.equal(env.panel.isConnected, false)
})

test('без Web Speech API фокус остаётся в поле и показывается подсказка', () => {
  const env = browser(false)
  const [button, , status] = env.panel.children
  button.listeners.click()
  assert.equal(env.document.activeElement, env.field)
  assert.match(status.textContent, /Win\+H/)
  env.dispose()
})
