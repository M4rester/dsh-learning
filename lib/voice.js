/**
 * Локальный голосовой ввод: HTTP-маршруты (только для авторизованной страницы dsh) и процесс Whisper.
 * Основано на deepseek-harness-voice-input (MIT, © Fedor Nachatoi), см. LICENSE-voice-input.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

export const BASE = '/plugins/dsh-learning/voice'
const WORKER = fileURLToPath(new URL('../scripts/stt-worker.js', import.meta.url))
const LIMIT = 8 * 1024 * 1024
const IDLE_MS = 10 * 60_000

export function createEngine({ model = 'onnx-community/whisper-base', worker = WORKER, dataDir } = {}) {
  const cache = dataDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'voice-input', 'models')
  const waiting = new Map()
  let child = null
  let status = { state: 'stopped', loaded: 0, total: 0, error: null }
  let idle = null

  function stop() {
    clearTimeout(idle)
    child?.kill()
    child = null
    for (const { reject } of waiting.values()) reject(new Error('Распознавание остановлено'))
    waiting.clear()
    status = { state: 'stopped', loaded: 0, total: 0, error: null }
  }

  /** Первый запуск скачивает модель, следующие только загружают её из кэша. */
  async function start() {
    if (child) return
    status = { state: 'loading', loaded: 0, total: 0, error: null }
    await mkdir(cache, { recursive: true })
    if (child) return
    // В десктоп-приложении execPath указывает на Electron: без этой переменной он откроет окно, а не скрипт.
    const own = spawn(process.execPath, [worker, model, cache], {
      stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true,
    })
    child = own
    let stderr = ''
    own.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000) })
    own.stdin.on('error', () => {})
    createInterface({ input: own.stdout }).on('line', (line) => {
      let message
      try { message = JSON.parse(line) } catch { return }
      if (child !== own) return
      if (message.type === 'progress') Object.assign(status, { loaded: message.loaded, total: message.total })
      if (message.type === 'ready') status.state = 'ready'
      if (message.type === 'fatal') status.error = message.error
      if (message.type === 'result') {
        const request = waiting.get(message.id)
        waiting.delete(message.id)
        if (message.error) request?.reject(new Error(message.error))
        else request?.resolve(message.text)
      }
    })
    const failed = (reason) => {
      if (child !== own) return
      child = null
      const error = status.error ?? reason
      status = { state: 'failed', loaded: 0, total: 0, error: /Cannot find (package|module)/.test(error)
        ? 'Не установлены зависимости: выполните npm install в папке плагина' : error }
      for (const { reject } of waiting.values()) reject(new Error(status.error))
      waiting.clear()
    }
    own.on('error', error => failed(error.message))
    own.on('exit', code => failed(stderr.trim() || `процесс распознавания завершился, код ${code}`))
  }

  async function transcribe(audio, language) {
    if (status.state !== 'ready') throw new Error('Модель ещё не загружена')
    clearTimeout(idle)
    const id = randomUUID()
    const path = join(tmpdir(), `dsh-voice-${id}.wav`)
    await writeFile(path, audio)
    try {
      return await new Promise((resolve, reject) => {
        if (!child) return reject(new Error('Распознавание остановлено'))
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error('Распознавание заняло больше 3 минут')) }, 180_000)
        const done = (fn) => (value) => { clearTimeout(timer); fn(value) }
        waiting.set(id, { resolve: done(resolve), reject: done(reject) })
        child.stdin.write(`${JSON.stringify({ id, path, language })}\n`)
      })
    } finally {
      await unlink(path).catch(() => {})
      // Простаивающая модель освобождает память для основной модели.
      if (waiting.size === 0) idle = setTimeout(stop, IDLE_MS).unref()
    }
  }

  return { start, stop, transcribe, status: () => ({ ...status, model }) }
}

const send = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    if ((size += chunk.length) > LIMIT) throw new Error('Запись слишком длинная')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export function voiceRoutes(engine) {
  const route = (name, method, handler) => ({
    kind: 'exact',
    path: `${BASE}/${name}`,
    handler: async (req, res) => {
      if (req.method !== method) return send(res, 405, { error: 'method not allowed' })
      try { send(res, 200, await handler(req)) } catch (error) { send(res, 500, { error: error.message }) }
    },
  })
  return [
    route('status', 'GET', async () => engine.status()),
    route('start', 'POST', async () => { await engine.start(); return engine.status() }),
    route('stop', 'POST', async () => { engine.stop(); return engine.status() }),
    route('transcribe', 'POST', async (req) => {
      if (!String(req.headers['content-type']).startsWith('audio/wav')) throw new Error('Ожидается audio/wav')
      const language = new URL(req.url, 'http://local').searchParams.get('lang')
      return { text: await engine.transcribe(await readBody(req), ['ru', 'en'].includes(language) ? language : 'auto') }
    }),
  ]
}
