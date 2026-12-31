import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import {
  DICTATION_BODY_LIMIT,
  DICTATION_LIMITS,
  DICTATION_STATUS_PATH,
  DICTATION_TRANSCRIBE_PATH,
  decodeDictationBase64,
  dictationRoute,
  dictationStatus,
  dictationTranscribeRoute,
  validateDictationWave,
} from '../lib/dictation.js'

function wavBytes(seconds, overrides = {}) {
  const sampleRate = overrides.sampleRate ?? 16000
  const channels = overrides.channels ?? 1
  const bits = overrides.bits ?? 16
  const samples = Math.round(seconds * sampleRate)
  const dataSize = samples * channels * (bits / 8)
  const bytes = new Uint8Array(44 + dataSize)
  const view = new DataView(bytes.buffer)
  const text = (at, value) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels * (bits / 8), true)
  view.setUint16(32, channels * (bits / 8), true); view.setUint16(34, bits, true)
  text(36, 'data'); view.setUint32(40, dataSize, true)
  return Buffer.from(bytes)
}

function provider(overrides = {}) {
  return {
    id: 'deepseek',
    name: 'DeepSeek Cloud',
    location: 'cloud',
    languages: ['auto'],
    preparation: { phase: 'ready' },
    ...overrides,
  }
}

function snapshot(providers, selection = {}) {
  return {
    providers,
    selection: {
      mode: 'explicit',
      providerId: providers[0]?.id ?? 'missing',
      language: 'auto',
      ...selection,
    },
  }
}

function fakeService(snap, options = {}) {
  const calls = { snapshot: 0, resolve: [], transcribe: [] }
  const service = {
    calls,
    snapshot() {
      calls.snapshot += 1
      if (options.snapshotError) throw new Error('snapshot failed')
      return snap
    },
    resolve(request) {
      calls.resolve.push(request)
      const id = request.providerId ?? snap.selection.providerId
      const entry = snap.providers.find(item => item.id === id)
      if (!entry) throw new Error(`Speech provider is unavailable: ${id}`)
      return { provider: { info: entry, transcribe: options.providerTranscribe }, audio: request.audio,
        language: request.language ?? snap.selection.language }
    },
    async transcribe(spec, signal) {
      calls.transcribe.push({ spec, signal })
      if (options.transcribe) return options.transcribe(spec, signal)
      return { text: 'Привет, мир', audioSeconds: 1.25, inferenceSeconds: 0.4 }
    },
  }
  return service
}

function ctxWith(service, { get = true } = {}) {
  return get ? { get: name => (name === 'speechToText' ? service : undefined) } : {}
}

function request(method, url, body) {
  if (body === undefined) {
    const req = new Readable({ read() {} })
    req.method = method
    req.url = url
    return req
  }
  const payload = typeof body === 'string' ? body : JSON.stringify(body)
  const req = Readable.from([Buffer.from(payload)])
  req.method = method
  req.url = url
  return req
}

function response() {
  const res = new EventEmitter()
  res.writableEnded = false
  res.destroyed = false
  res.status = null
  res.payload = null
  res.writeHead = status => { res.status = status }
  res.end = text => {
    res.writableEnded = true
    res.payload = text ? JSON.parse(text) : null
  }
  return res
}

async function call(route, method, body) {
  const req = request(method, route.path, body)
  const res = response()
  await route.handler(req, res)
  return { status: res.status, body: res.payload }
}

const AUDIO = wavBytes(0.5)
const AUDIO_BASE64 = AUDIO.toString('base64')

test('dictation limits match the DSH controller defaults', () => {
  assert.equal(DICTATION_LIMITS.maxDurationSeconds, 120)
  assert.equal(DICTATION_LIMITS.maxAudioBytes, 4 * 1024 * 1024)
  assert.equal(DICTATION_LIMITS.sampleRate, 16000)
  assert.ok(DICTATION_BODY_LIMIT > AUDIO_BASE64.length)
})

test('canonical WAV is validated and base64 is decoded strictly', () => {
  const audio = decodeDictationBase64(AUDIO_BASE64)
  assert.deepEqual([...audio], [...AUDIO])
  assert.equal(validateDictationWave(audio), 0.5)
  assert.equal(validateDictationWave(wavBytes(120)), 120, 'ровно 120 секунд допустимы')
  assert.throws(() => validateDictationWave(wavBytes(121)), error => error.code === 'audio-long' && /120/.test(error.message))

  assert.throws(() => decodeDictationBase64(''), error => error.code === 'audio')
  assert.throws(() => decodeDictationBase64(undefined), error => error.code === 'audio')
  assert.throws(() => decodeDictationBase64(AUDIO_BASE64.slice(0, -1)), error => error.code === 'audio')
  assert.throws(() => decodeDictationBase64('data:audio/wav;base64,' + AUDIO_BASE64), error => error.code === 'audio')
  assert.throws(() => decodeDictationBase64(AUDIO_BASE64.replace('A', ' ')), error => error.code === 'audio')
  assert.throws(() => decodeDictationBase64('!!!!'), error => error.code === 'audio')
})

test('WAV header, shape and size are checked strictly', () => {
  const valid = wavBytes(0.25)
  const mutate = (fn) => {
    const copy = Buffer.from(valid)
    fn(copy)
    return copy
  }
  assert.throws(() => validateDictationWave(Buffer.alloc(0)), error => error.code === 'audio')
  assert.throws(() => validateDictationWave(Buffer.alloc(45)), error => error.code === 'audio')
  assert.throws(() => validateDictationWave(mutate(b => b.write('RIFX', 0, 'ascii'))), error => error.code === 'audio')
  assert.throws(() => validateDictationWave(mutate(b => b.write('WAVX', 8, 'ascii'))), error => error.code === 'audio')
  assert.throws(() => validateDictationWave(mutate(b => b.writeUInt16LE(2, 22))), error => error.code === 'audio', 'моно')
  assert.throws(() => validateDictationWave(mutate(b => b.writeUInt32LE(48000, 24))), error => error.code === 'audio', '16 кГц')
  assert.throws(() => validateDictationWave(mutate(b => b.writeUInt16LE(8, 34))), error => error.code === 'audio', 'PCM16')
  assert.throws(() => validateDictationWave(mutate(b => b.writeUInt32LE(1, 40))), error => error.code === 'audio', 'длина data')
  assert.throws(() => validateDictationWave(mutate(b => b.writeUInt32LE(1, 4))), error => error.code === 'audio', 'длина RIFF')
  assert.throws(() => validateDictationWave(Buffer.concat([valid, Buffer.from([0])])), error => error.code === 'audio', 'нечётная data')
  assert.throws(() => validateDictationWave(wavBytes(0.25, { sampleRate: 8000 })), error => error.code === 'audio')
})

test('default byte and duration limits are enforced with the right codes', () => {
  assert.throws(() => validateDictationWave(Buffer.alloc(DICTATION_LIMITS.maxAudioBytes + 2)), error => error.code === 'audio-size')
  assert.throws(() => decodeDictationBase64('A'.repeat(Math.ceil(DICTATION_LIMITS.maxAudioBytes / 3) * 4 + 4)), error => error.code === 'audio-size')
  const large = Buffer.concat([Buffer.alloc(4 * 1024 * 1024), Buffer.from([0, 0])])
  assert.throws(() => decodeDictationBase64(large.toString('base64')), error => error.code === 'audio-size')
})

test('status is unavailable without speechToText and explains why', async () => {
  const route = dictationRoute(ctxWith(null))
  const result = await call(route, 'GET')
  assert.equal(result.status, 200)
  assert.equal(result.body.available, false)
  assert.equal(result.body.ready, false)
  assert.equal(result.body.code, 'service')
  assert.match(result.body.message, /speechToText/)
  assert.equal(result.body.limits.maxDurationSeconds, 120)

  const broken = await call(dictationRoute({ get: () => { throw new Error('service failed') } }), 'GET')
  assert.equal(broken.body.available, false)
  assert.equal(broken.body.code, 'service')

  const throwing = await call(dictationRoute(ctxWith(fakeService({}, { snapshotError: true }))), 'GET')
  assert.equal(throwing.body.available, false)
  assert.equal(throwing.body.code, 'service')

  assert.equal((await call(route, 'POST', {})).status, 405)
})

test('status reports the selected provider, its location, readiness and Russian support', () => {
  const ready = dictationStatus(fakeService(snapshot([provider({ secret: 'hidden', preparation: { phase: 'ready', detail: 'x' } })])))
  assert.equal(ready.available, true)
  assert.equal(ready.ready, true)
  assert.equal(ready.privacy, 'cloud')
  assert.equal(ready.selected.id, 'deepseek')
  assert.match(ready.message, /DeepSeek Cloud/)
  assert.match(ready.message, /облачный сервис/)
  assert.equal(ready.russian.listed, false)
  assert.equal(ready.russian.automatic, true)
  assert.match(ready.russian.note, /автоопределение/)
  assert.deepEqual(Object.keys(ready.providers[0]).sort(), ['id', 'languages', 'location', 'name', 'phase'])
  assert.ok(!JSON.stringify(ready).includes('hidden'))
  assert.ok(!JSON.stringify(ready).includes('detail'))

  const local = dictationStatus(fakeService(snapshot([provider({ id: 'local', location: 'host-local', languages: ['auto', 'ru'] })])))
  assert.equal(local.privacy, 'local')
  assert.match(local.message, /локально/)
  assert.equal(local.russian.listed, true)

  const signIn = dictationStatus(fakeService(snapshot([provider({ preparation: { phase: 'unavailable' } })])))
  assert.equal(signIn.ready, false)
  assert.equal(signIn.code, 'sign-in')
  assert.match(signIn.message, /аккаунт DeepSeek|API-ключ/)

  const prepare = dictationStatus(fakeService(snapshot([provider({ location: 'host-local', preparation: { phase: 'unprepared' } })])))
  assert.equal(prepare.code, 'prepare')
  assert.match(prepare.message, /не подготовлен/)

  const failed = dictationStatus(fakeService(snapshot([provider({ preparation: { phase: 'failed' } })])))
  assert.equal(failed.code, 'failed')

  const waiting = dictationStatus(fakeService(snapshot([provider({ preparation: { phase: 'downloading' } })])))
  assert.equal(waiting.code, 'wait')

  const noProviders = dictationStatus(fakeService({ providers: [], selection: { mode: 'auto', providerId: 'x', language: 'auto' } }))
  assert.equal(noProviders.available, false)
  assert.equal(noProviders.code, 'no-provider')

  const missing = dictationStatus(fakeService(snapshot([provider()], { providerId: 'gone' })))
  assert.equal(missing.ready, false)
  assert.equal(missing.code, 'provider-missing')
})

test('transcribe validates audio, uses the saved provider and returns only transcript fields', async () => {
  const service = fakeService(snapshot([provider(), provider({ id: 'other', name: 'Other', languages: ['ru', 'auto'] })]))
  const route = dictationTranscribeRoute(ctxWith(service))
  assert.equal(route.path, DICTATION_TRANSCRIBE_PATH)
  const result = await call(route, 'POST', {
    audioBase64: AUDIO_BASE64,
    // Попытка клиента переопределить выбор пользователя должна игнорироваться.
    providerId: 'other',
    language: 'ru',
  })
  assert.equal(result.status, 200)
  assert.deepEqual(result.body, { text: 'Привет, мир', audioSeconds: 1.25, inferenceSeconds: 0.4 })
  assert.equal(service.calls.resolve.length, 1)
  assert.deepEqual(Object.keys(service.calls.resolve[0]).sort(), ['audio'])
  assert.ok(service.calls.resolve[0].audio.equals(AUDIO))
  assert.equal(service.calls.transcribe.length, 1)
  assert.equal(service.calls.transcribe[0].spec.provider.info.id, 'deepseek', 'выбранный пользователем провайдер не подменяется')
  assert.ok(service.calls.transcribe[0].signal instanceof AbortSignal)
  assert.ok(!JSON.stringify(result.body).includes('audioBase64'))
})

test('transcribe is unavailable without the service or a ready provider', async () => {
  const missing = await call(dictationTranscribeRoute(ctxWith(null, { get: false })), 'POST', { audioBase64: AUDIO_BASE64 })
  assert.equal(missing.status, 503)
  assert.equal(missing.body.code, 'service')
  assert.match(missing.body.error, /speechToText/)

  const noService = await call(dictationTranscribeRoute(ctxWith(null)), 'POST', { audioBase64: AUDIO_BASE64 })
  assert.equal(noService.status, 503)
  assert.equal(noService.body.code, 'service')

  const service = fakeService(snapshot([provider({ preparation: { phase: 'unprepared' } })]))
  const notReady = await call(dictationTranscribeRoute(ctxWith(service)), 'POST', { audioBase64: AUDIO_BASE64 })
  assert.equal(notReady.status, 503)
  assert.equal(notReady.body.code, 'provider')
  assert.equal(service.calls.transcribe.length, 0)
  assert.equal(service.calls.resolve.length, 0)

  const notPost = await call(dictationTranscribeRoute(ctxWith(fakeService(snapshot([provider()])))), 'GET')
  assert.equal(notPost.status, 405)
  assert.equal(DICTATION_STATUS_PATH, '/plugins/dsh-learning/dictation')
})

test('transcribe rejects malformed bodies, base64 and WAV before calling the provider', async () => {
  const service = fakeService(snapshot([provider()]))
  const route = dictationTranscribeRoute(ctxWith(service))
  const cases = [
    ['{bad json', 400],
    ['[]', 400],
    [{}, 400],
    [{ audioBase64: 42 }, 400],
    [{ audioBase64: AUDIO_BASE64.slice(0, -2) }, 400],
    [{ audioBase64: wavBytes(0.1, { sampleRate: 8000 }).toString('base64') }, 400],
  ]
  for (const [body, status] of cases) {
    const result = await call(route, 'POST', body)
    assert.equal(result.status, status, JSON.stringify(body).slice(0, 60))
    assert.equal(typeof result.body.error, 'string')
  }
  const tooBig = await call(route, 'POST', JSON.stringify({ audioBase64: 'A'.repeat(DICTATION_BODY_LIMIT + 16) }))
  assert.equal(tooBig.status, 413)
  assert.equal(service.calls.resolve.length, 0)
  assert.equal(service.calls.transcribe.length, 0)
})

test('provider failures get a safe Russian message and do not leak the raw error', async () => {
  const limited = fakeService(snapshot([provider()]), {
    async transcribe() {
      const error = new Error('rate limit at vendor')
      error.code = 'rate-limited'
      throw error
    },
  })
  const limitedResult = await call(dictationTranscribeRoute(ctxWith(limited)), 'POST', { audioBase64: AUDIO_BASE64 })
  assert.equal(limitedResult.status, 502)
  assert.match(limitedResult.body.error, /частоту/)
  assert.ok(!limitedResult.body.error.includes('vendor'))

  const secret = fakeService(snapshot([provider()]), {
    async transcribe() { throw new Error('sk-secret-key internal text') },
  })
  const secretResult = await call(dictationTranscribeRoute(ctxWith(secret)), 'POST', { audioBase64: AUDIO_BASE64 })
  assert.equal(secretResult.status, 502)
  assert.equal(secretResult.body.error, 'Не удалось распознать речь. Повторите попытку.')
  assert.ok(!JSON.stringify(secretResult.body).includes('sk-secret'))

  const badShape = fakeService(snapshot([provider()]), { async transcribe() { return { text: 5 } } })
  const badShapeResult = await call(dictationTranscribeRoute(ctxWith(badShape)), 'POST', { audioBase64: AUDIO_BASE64 })
  assert.equal(badShapeResult.status, 502)
  assert.equal(badShapeResult.body.code, 'transcription')

  const statused = fakeService(snapshot([provider()]), {
    async transcribe() {
      const error = new Error('secret status diagnostics')
      error.status = 418
      throw error
    },
  })
  const statusedResult = await call(dictationTranscribeRoute(ctxWith(statused)), 'POST', { audioBase64: AUDIO_BASE64 })
  assert.equal(statusedResult.status, 502)
  assert.equal(statusedResult.body.code, 'transcription')
  assert.equal(statusedResult.body.error, 'Не удалось распознать речь. Повторите попытку.')
  assert.ok(!JSON.stringify(statusedResult.body).includes('secret status'))

  for (const [code, pattern] of [
    ['invalid-audio', /аудио/],
    ['timeout', /вовремя/],
    ['service-unavailable', /временно недоступен/],
    ['service-error', /вернул ошибку/],
  ]) {
    const service = fakeService(snapshot([provider()]), {
      async transcribe() {
        const error = new Error('vendor diagnostics')
        error.code = code
        throw error
      },
    })
    const result = await call(dictationTranscribeRoute(ctxWith(service)), 'POST', { audioBase64: AUDIO_BASE64 })
    assert.equal(result.status, 502)
    assert.match(result.body.error, pattern)
  }
})

test('closing the connection aborts transcribe and yields a cancellation response', async () => {
  let release
  let seenSignal
  const service = fakeService(snapshot([provider()]), {
    transcribe(spec, signal) {
      seenSignal = signal
      return new Promise((resolve, reject) => {
        release = resolve
        signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
      })
    },
  })
  const route = dictationTranscribeRoute(ctxWith(service))
  const req = request('POST', route.path, { audioBase64: AUDIO_BASE64 })
  const res = response()
  const pending = route.handler(req, res)
  while (service.calls.transcribe.length === 0) await new Promise(resolve => setTimeout(resolve, 1))
  assert.equal(seenSignal.aborted, false)
  res.emit('close')
  await pending
  assert.equal(seenSignal.aborted, true)
  assert.equal(res.status, 499)
  assert.equal(res.payload.code, 'cancelled')
  release?.({ text: 'поздно', audioSeconds: 1, inferenceSeconds: 1 })
})
