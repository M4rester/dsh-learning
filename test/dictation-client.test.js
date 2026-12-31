import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClient, fakeTimers } from '../test-helpers/client.js'
import {
  DICTATION_LIMITS as SERVER_DICTATION_LIMITS,
  DICTATION_STATUS_PATH,
  DICTATION_TRANSCRIBE_PATH,
} from '../lib/dictation.js'

function fakeTrack() {
  const listeners = new Map()
  return {
    stopped: 0,
    addEventListener(type, listener, options) {
      const list = listeners.get(type) ?? []
      list.push({ listener, signal: options?.signal })
      listeners.set(type, list)
    },
    stop() { this.stopped += 1 },
    ended() {
      for (const { listener } of listeners.get('ended') ?? []) listener()
    },
  }
}

function fakeStream() {
  const track = fakeTrack()
  return { track, getTracks: () => [track] }
}

function recorderEnv(overrides = {}) {
  const stream = overrides.stream ?? fakeStream()
  const env = {
    stream,
    mediaDevices: { getUserMedia: async () => stream },
    MediaRecorder: class FakeMediaRecorder {
      constructor(source) {
        this.stream = source
        this.state = 'inactive'
        this.mimeType = 'audio/webm'
        env.recorders.push(this)
      }
      start() { this.state = 'recording' }
      stop() {
        if (this.state !== 'recording') throw new Error('not recording')
        this.state = 'inactive'
        if (this.emitData !== false) this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])]) })
        this.onstop?.()
      }
    },
    AudioContext: class FakeAudioContext {
      constructor() {
        this.state = 'running'
        this.closed = 0
        env.contexts.push(this)
      }
      createAnalyser() { return { fftSize: 0, getFloatTimeDomainData(samples) { samples.fill(0) } } }
      createMediaStreamSource() { return { connect() {} } }
      async decodeAudioData() { return { duration: env.decodedDuration ?? 0.5 } }
      async close() { this.state = 'closed'; this.closed += 1 }
    },
    OfflineAudioContext: class FakeOfflineAudioContext {
      constructor(channels, length, sampleRate) {
        this.channels = channels
        this.length = length
        this.sampleRate = sampleRate
        env.offline.push(this)
      }
      createBufferSource() { return { buffer: null, connect() {}, start() {} } }
      async startRendering() {
        const samples = new Float32Array(this.length)
        samples[0] = 0.5
        return { getChannelData: () => samples }
      }
    },
    ...overrides,
  }
  env.recorders = []
  env.contexts = []
  env.offline = []
  return env
}

function sessionRecorder(client, { onLimit, onInterrupt, start, stop, dispose } = {}) {
  const recorder = {
    starts: 0, stops: 0, disposes: 0, onLimit, onInterrupt,
    async start() { this.starts += 1; if (start) return start(this) },
    async stop() { this.stops += 1; if (stop) return stop(this); return client.dictationEncodeWave(new Float32Array(160)) },
    async dispose() { this.disposes += 1; if (dispose) return dispose(this) },
  }
  return recorder
}

test('client WAV encoding is canonical 16 kHz mono PCM16 and base64 round-trips', async () => {
  const client = await loadClient()
  const samples = new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2])
  const wav = client.dictationEncodeWave(samples)
  assert.ok(wav instanceof Uint8Array)
  assert.equal(wav.length, 44 + samples.length * 2)
  const view = new DataView(wav.buffer)
  const ascii = (start, end) => Buffer.from(wav.subarray(start, end)).toString('ascii')
  assert.equal(ascii(0, 4), 'RIFF')
  assert.equal(ascii(8, 12), 'WAVE')
  assert.equal(ascii(12, 16), 'fmt ')
  assert.equal(ascii(36, 40), 'data')
  assert.equal(view.getUint32(4, true), wav.length - 8)
  assert.equal(view.getUint32(16, true), 16)
  assert.equal(view.getUint16(20, true), 1, 'PCM')
  assert.equal(view.getUint16(22, true), 1, 'моно')
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint32(28, true), 32000)
  assert.equal(view.getUint16(32, true), 2)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), samples.length * 2)
  assert.deepEqual(Array.from({ length: samples.length }, (_, i) => view.getInt16(44 + i * 2, true)),
    [0, 16384, -16384, 32767, -32768, 32767, -32768])
  assert.deepEqual([...Buffer.from(client.dictationBase64(wav), 'base64')], [...wav])
  assert.equal(client.DICTATION_LIMITS.maxDurationSeconds, 120)
  assert.equal(client.DICTATION_LIMITS.maxAudioBytes, 4 * 1024 * 1024)
  assert.equal(client.DICTATION_LIMITS.sampleRate, 16000)
  assert.equal(client.dictationAudioProblem(client.dictationEncodeWave(new Float32Array(16000))), null)
  assert.equal(client.dictationAudioProblem(new Uint8Array(4 * 1024 * 1024 + 1)), 'too-large')
})

test('client dictation contract matches the host route and limits', async () => {
  const client = await loadClient()
  assert.equal(client.DICTATION_STATUS_URL, DICTATION_STATUS_PATH)
  assert.equal(client.DICTATION_TRANSCRIBE_URL, DICTATION_TRANSCRIBE_PATH)
  assert.equal(client.DICTATION_LIMITS.maxDurationSeconds, SERVER_DICTATION_LIMITS.maxDurationSeconds)
  assert.equal(client.DICTATION_LIMITS.maxAudioBytes, SERVER_DICTATION_LIMITS.maxAudioBytes)
  assert.equal(client.DICTATION_LIMITS.sampleRate, SERVER_DICTATION_LIMITS.sampleRate)
})

test('default transcribe posts base64 to the host route and maps provider and network errors', async () => {
  const client = await loadClient()
  const originalFetch = globalThis.fetch
  try {
    const calls = []
    const signal = new AbortController().signal
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options })
      return { ok: true, async json() { return { text: 'Ответ' } } }
    }
    const result = await client.defaultDictationTranscribe({ audioBase64: 'AAAA', signal })
    assert.equal(result.text, 'Ответ')
    assert.equal(calls[0].url, DICTATION_TRANSCRIBE_PATH)
    assert.equal(calls[0].options.method, 'POST')
    assert.equal(calls[0].options.headers['content-type'], 'application/json')
    assert.deepEqual(JSON.parse(calls[0].options.body), { audioBase64: 'AAAA' })
    assert.equal(calls[0].options.signal, signal)

    globalThis.fetch = async () => ({ ok: false, async json() { return { code: 'provider', error: 'Провайдер не готов' } } })
    await assert.rejects(client.defaultDictationTranscribe({ audioBase64: 'AAAA', signal }),
      error => error instanceof client.DictationRequestError && error.kind === 'provider'
        && error.message === 'Провайдер не готов')

    globalThis.fetch = async () => { throw new TypeError('network') }
    await assert.rejects(client.defaultDictationTranscribe({ audioBase64: 'AAAA', signal }),
      error => error instanceof client.DictationRequestError && error.kind === 'server'
        && /связаться/.test(error.message))

    globalThis.fetch = async () => ({ ok: true, async json() { return { text: 5 } } })
    await assert.rejects(client.defaultDictationTranscribe({ audioBase64: 'AAAA', signal }),
      error => error instanceof client.DictationRequestError && error.kind === 'server')

    globalThis.fetch = async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }) }
    await assert.rejects(client.defaultDictationTranscribe({ audioBase64: 'AAAA', signal }),
      error => error.name === 'AbortError')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('dictation inserts at the saved cursor or replaces the saved selection and keeps all other fields', async () => {
  const client = await loadClient()
  assert.equal(client.dictationFieldKey('open', 'learn:answer'), 'open:learn:answer')
  assert.deepEqual(client.dictationField('custom:learn:answer:0'), { part: 'custom', id: 'learn:answer:0' })
  assert.equal(client.dictationField('other:x'), null)

  assert.deepEqual(client.dictationInsertText('abc', { start: 1, end: 1 }, 'X'),
    { value: 'aXbc', selectionStart: 2, selectionEnd: 2 })
  assert.deepEqual(client.dictationInsertText('abc', { start: 1, end: 2 }, 'X'),
    { value: 'aXc', selectionStart: 2, selectionEnd: 2 }, 'выделение заменяется вставкой')
  assert.deepEqual(client.dictationInsertText('abc', { start: 2, end: 1 }, 'X'),
    { value: 'aXc', selectionStart: 2, selectionEnd: 2 }, 'обратное выделение нормализуется')
  assert.deepEqual(client.dictationInsertText('abc', { start: 99, end: 120 }, 'X'),
    { value: 'abcX', selectionStart: 4, selectionEnd: 4 }, 'позиция обрезается по длине')
  assert.deepEqual(client.dictationInsertText('abc', null, 'X'),
    { value: 'abcX', selectionStart: 4, selectionEnd: 4 }, 'без сохранённого курсора — в конец')
  assert.deepEqual(client.dictationInsertText('abc', { start: 1, end: 1 }, ''),
    { value: 'abc', selectionStart: 1, selectionEnd: 1 }, 'пустой текст ничего не меняет')

  const values = {
    'learn:answer': 'было',
    'learn:thoughts': 'мысль',
    'learn:answer:0': { selected: 'Вариант', custom: 'старое' },
    'learn:confidence:0': 50,
  }
  const open = client.dictationApplyText(values, 'open:learn:answer', { start: 2, end: 2 }, '!')
  assert.equal(open.values['learn:answer'], 'бы!ло')
  assert.deepEqual(open.caret, { start: 3, end: 3 })
  assert.equal(open.values['learn:thoughts'], 'мысль')
  assert.deepEqual(open.values['learn:answer:0'], values['learn:answer:0'])
  assert.equal(open.values['learn:confidence:0'], 50)
  assert.equal(values['learn:answer'], 'было', 'исходные значения не мутируются')

  const custom = client.dictationApplyText(values, 'custom:learn:answer:0', { start: 0, end: 0 }, 'Новое: ')
  assert.deepEqual(custom.values['learn:answer:0'], { selected: null, custom: 'Новое: старое' })
  assert.equal(custom.values['learn:answer'], 'было')
  assert.equal(custom.values['learn:thoughts'], 'мысль')

  const thoughts = client.dictationApplyText(values, 'thoughts:learn:thoughts', null, '!')
  assert.equal(thoughts.values['learn:thoughts'], 'мысль!')
  assert.equal(thoughts.values['learn:answer'], 'было')
  assert.equal(client.dictationApplyText(values, 'unknown:learn:answer', null, 'X'), null)
})

test('dictation environment checks secure context, MediaRecorder and Web Audio', async () => {
  const client = await loadClient()
  const full = {
    isSecureContext: true,
    navigator: { mediaDevices: { getUserMedia() {} } },
    MediaRecorder: class {},
    AudioContext: class {},
    OfflineAudioContext: class {},
  }
  assert.equal(client.dictationEnvironment(full).available, true)
  assert.equal(client.dictationEnvironment({ ...full, isSecureContext: false }).reason, 'insecure')
  assert.equal(client.dictationEnvironment({ ...full, navigator: {} }).reason, 'no-media')
  assert.equal(client.dictationEnvironment({ ...full, MediaRecorder: undefined }).reason, 'no-recorder')
  assert.equal(client.dictationEnvironment({ ...full, OfflineAudioContext: undefined }).reason, 'no-audio')
  assert.match(client.dictationEnvironment({ ...full, isSecureContext: false }).message, /HTTPS|localhost/)
  assert.equal(client.formatDictationTime(0), '0:00')
  assert.equal(client.formatDictationTime(61000), '1:01')
  assert.equal(client.dictationStatusNotice({ message: 'M', ready: true, russian: { note: 'R' } }), 'M R')
  assert.equal(client.dictationStatusNotice({ message: 'M', ready: false, russian: { note: 'R' } }), 'M')
})

test('recorder captures, resamples and releases the stream and AudioContext', async () => {
  const client = await loadClient()
  const env = recorderEnv()
  const recorder = new client.DictationRecorder(env)
  await recorder.start()
  assert.equal(env.recorders[0].state, 'recording')
  assert.equal(env.contexts.length, 1)
  const wav = await recorder.stop()
  assert.equal(wav.length, 44 + 8000 * 2)
  assert.equal(Buffer.from(wav.subarray(0, 4)).toString('ascii'), 'RIFF')
  assert.equal(env.stream.track.stopped >= 1, true)
  assert.equal(env.contexts[0].state, 'closed')
  assert.equal(env.contexts[0].closed, 1)
  assert.equal(env.offline[0].channels, 1)
  assert.equal(env.offline[0].sampleRate, 16000)
  assert.equal(env.recorders[0].state, 'inactive')
})

test('recorder maps permission, missing device, busy device and unsupported browser to clear errors', async () => {
  const client = await loadClient()
  for (const [name, kind] of [
    ['NotAllowedError', 'permission'],
    ['NotFoundError', 'device-missing'],
    ['NotReadableError', 'device-busy'],
  ]) {
    const env = recorderEnv({
      mediaDevices: { async getUserMedia() { throw Object.assign(new Error(name), { name }) } },
    })
    const recorder = new client.DictationRecorder(env)
    await assert.rejects(recorder.start(), error => error instanceof client.DictationRecordingError && error.kind === kind)
  }
  const noRecorder = recorderEnv({ MediaRecorder: undefined })
  await assert.rejects(new client.DictationRecorder(noRecorder).start(), error => error.kind === 'unavailable')
  assert.match(client.dictationErrorMessage('permission'), /микрофон/i)
})

test('cancelling while the permission prompt is pending releases the granted tracks', async () => {
  const client = await loadClient()
  let grant
  const env = recorderEnv({
    mediaDevices: { getUserMedia: () => new Promise(resolve => { grant = resolve }) },
  })
  const recorder = new client.DictationRecorder(env)
  const starting = recorder.start()
  await recorder.dispose()
  const stream = fakeStream()
  grant(stream)
  await assert.rejects(starting, error => error.kind === 'cancelled')
  assert.equal(stream.track.stopped, 1)
})

test('device loss interrupts recording and releases resources; the duration timer stops capture', async () => {
  const client = await loadClient()
  let interrupted = null
  const env = recorderEnv({ onInterrupt: error => { interrupted = error } })
  const recorder = new client.DictationRecorder(env)
  await recorder.start()
  env.stream.track.ended()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(interrupted?.kind, 'interrupted')
  assert.equal(env.stream.track.stopped >= 1, true)
  assert.equal(env.contexts[0].state, 'closed')

  const timers = fakeTimers()
  let limit = 0
  const timed = recorderEnv({
    maxDurationSeconds: 5,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    onLimit: () => { limit += 1 },
  })
  const timedRecorder = new client.DictationRecorder(timed)
  await timedRecorder.start()
  assert.equal(timers.size, 1)
  timers.advance(5000)
  assert.equal(limit, 1)
  await timedRecorder.stop()
  assert.equal(timers.size, 0)
})

test('an empty recording reports "empty" and still releases resources', async () => {
  const client = await loadClient()
  const env = recorderEnv()
  const recorder = new client.DictationRecorder(env)
  await recorder.start()
  env.recorders[0].emitData = false
  await assert.rejects(recorder.stop(), error => error.kind === 'empty')
  assert.equal(env.stream.track.stopped >= 1, true)
  assert.equal(env.contexts[0].state, 'closed')
})

test('dictation session records, transcribes, inserts into the starting field and never auto-submits', async () => {
  const client = await loadClient()
  const phases = []
  const results = []
  const transcribed = []
  const wav = client.dictationEncodeWave(new Float32Array(160))
  let recorder
  let submitted = 0
  const session = new client.DictationSession({
    createRecorder: (callbacks) => {
      recorder = sessionRecorder(client, callbacks)
      return recorder
    },
    transcribe: async ({ audioBase64, signal }) => {
      transcribed.push({ audioBase64, signal })
      return { text: 'Привет', audioSeconds: 0.1, inferenceSeconds: 0.2 }
    },
    onChange: state => phases.push(state.phase),
    onResult: payload => results.push(payload),
  })
  // Имитация компонента: результат меняет только черновик, отправка остаётся ручной кнопкой.
  const draft = { 'learn:answer': 'было', 'learn:thoughts': 'мысль', submit: () => { submitted += 1 } }
  session.onResult = payload => {
    results.push(payload)
    const applied = client.dictationApplyText(draft, payload.fieldKey, payload.selection, payload.text)
    Object.assign(draft, applied.values)
  }
  assert.equal(await session.start('open:learn:answer', { start: 2, end: 2 }), true)
  assert.equal(recorder.starts, 1)
  assert.equal(session.snapshot().phase, 'recording')
  assert.equal(await session.stop(), true)
  assert.deepEqual(phases, ['requesting', 'recording', 'processing', 'transcribing', 'success'])
  assert.equal(results.length, 1)
  assert.deepEqual(results[0], { fieldKey: 'open:learn:answer', selection: { start: 2, end: 2 }, text: 'Привет' })
  assert.equal(transcribed.length, 1)
  assert.ok(transcribed[0].signal instanceof AbortSignal)
  assert.deepEqual([...Buffer.from(transcribed[0].audioBase64, 'base64')], [...wav])
  assert.equal(draft['learn:answer'], 'быПриветло')
  assert.equal(draft['learn:thoughts'], 'мысль', 'соседнее поле не изменено')
  assert.equal(submitted, 0, 'автоматической отправки нет')
  assert.equal(recorder.stops, 1)
  assert.equal(recorder.disposes >= 1, true)
  assert.match(session.snapshot().message, /Текст вставлен/)
})

test('starting a second field while one is active is refused; a failed capture explains why', async () => {
  const client = await loadClient()
  let created = 0
  const session = new client.DictationSession({
    createRecorder: (callbacks) => {
      created += 1
      return sessionRecorder(client, { ...callbacks, start() { throw new client.DictationRecordingError('permission') } })
    },
    onChange: () => {},
  })
  assert.equal(await session.start('open:a', null), false)
  assert.equal(session.snapshot().phase, 'error')
  assert.equal(session.snapshot().errorKind, 'permission')
  assert.match(session.snapshot().message, /Доступ к микрофону запрещён/)
  assert.equal(created, 1)

  let resolveStart
  let secondCreated = 0
  const session2 = new client.DictationSession({
    createRecorder: (callbacks) => {
      secondCreated += 1
      return sessionRecorder(client, { ...callbacks, start: () => new Promise(resolve => { resolveStart = resolve }) })
    },
    onChange: () => {},
  })
  const starting = session2.start('open:a', null)
  assert.equal(await session2.start('open:b', null), false, 'второй захват не стартует')
  assert.equal(secondCreated, 1)
  resolveStart()
  assert.equal(await starting, true)
})

test('cancel during recording and cancellation while permission is pending never insert text', async () => {
  const client = await loadClient()
  const results = []
  let recorder
  const session = new client.DictationSession({
    createRecorder: (callbacks) => {
      recorder = sessionRecorder(client, callbacks)
      return recorder
    },
    transcribe: async () => { throw new Error('не должен вызываться') },
    onResult: payload => results.push(payload),
  })
  assert.equal(await session.start('open:a', { start: 0, end: 0 }), true)
  assert.equal(await session.cancel(), true)
  assert.equal(session.snapshot().phase, 'idle')
  assert.match(session.snapshot().message, /Запись отменена/)
  assert.equal(recorder.stops, 0)
  assert.ok(recorder.disposes >= 1)
  assert.equal(results.length, 0)

  let resolveGrant
  let pendingRecorder
  const pending = new client.DictationSession({
    createRecorder: (callbacks) => {
      pendingRecorder = sessionRecorder(client, { ...callbacks, start: () => new Promise(resolve => { resolveGrant = resolve }) })
      return pendingRecorder
    },
    onChange: () => {},
    onResult: payload => results.push(payload),
  })
  const starting = pending.start('open:a', null)
  assert.equal(await pending.cancel(), true)
  resolveGrant()
  assert.equal(await starting, false)
  assert.equal(pending.snapshot().phase, 'idle')
  assert.equal(pendingRecorder.disposes >= 1, true)
  assert.equal(results.length, 0)
})

test('cancel resets the session so a new capture can start', async () => {
  const client = await loadClient()
  let recorder
  let created = 0
  const session = new client.DictationSession({
    createRecorder: (callbacks) => {
      created += 1
      recorder = sessionRecorder(client, callbacks)
      return recorder
    },
    transcribe: async () => ({ text: 'Ок' }),
    onResult: () => {},
  })
  assert.equal(await session.start('open:a', null), true)
  assert.equal(await session.cancel(), true)
  assert.equal(session.snapshot().phase, 'idle')
  assert.equal(await session.start('open:a', null), true)
  assert.equal(await session.stop(), true)
  assert.equal(created, 2)
  assert.equal(recorder.starts, 1)
})

test('cancel during transcription aborts the request and ignores the late result', async () => {
  const client = await loadClient()
  const results = []
  let signal
  let release
  const session = new client.DictationSession({
    createRecorder: (callbacks) => sessionRecorder(client, callbacks),
    transcribe: ({ signal: requestSignal }) => {
      signal = requestSignal
      return new Promise(resolve => { release = resolve })
    },
    onResult: payload => results.push(payload),
  })
  await session.start('thoughts:learn:thoughts', null)
  const stopping = session.stop()
  while (!signal) await new Promise(resolve => setTimeout(resolve, 1))
  assert.equal(signal.aborted, false)
  await session.cancel()
  assert.equal(signal.aborted, true)
  release({ text: 'поздно' })
  assert.equal(await stopping, false)
  assert.equal(results.length, 0)
  assert.equal(session.snapshot().phase, 'idle')
  assert.match(session.snapshot().message, /Распознавание отменено/)
})

test('provider errors are shown, retry works and empty speech is an error', async () => {
  const client = await loadClient()
  const results = []
  let attempt = 0
  const session = new client.DictationSession({
    createRecorder: (callbacks) => sessionRecorder(client, callbacks),
    transcribe: async () => {
      attempt += 1
      if (attempt === 1) throw new client.DictationRequestError('provider', 'Выбранный провайдер не готов.')
      if (attempt === 2) return { text: '   ' }
      return { text: 'Готово' }
    },
    onResult: payload => results.push(payload),
  })
  assert.equal(await session.start('open:a', null), true)
  assert.equal(await session.stop(), false)
  assert.equal(session.snapshot().phase, 'error')
  assert.equal(session.snapshot().errorKind, 'provider')
  assert.equal(session.snapshot().message, 'Выбранный провайдер не готов.')

  assert.equal(await session.start('open:a', null), true, 'повтор после ошибки')
  assert.equal(await session.stop(), false)
  assert.equal(session.snapshot().phase, 'error')
  assert.equal(session.snapshot().errorKind, 'no-speech')
  assert.match(session.snapshot().message, /Речь не распознана/)

  assert.equal(await session.start('open:a', null), true, 'ещё один повтор')
  assert.equal(await session.stop(), true)
  assert.equal(results.length, 1)
  assert.equal(results[0].text, 'Готово')
})

test('oversized audio is rejected before any transcription request', async () => {
  const client = await loadClient()
  let transcribeCalls = 0
  const session = new client.DictationSession({
    createRecorder: (callbacks) => sessionRecorder(client, {
      ...callbacks,
      stop: () => new Uint8Array(4 * 1024 * 1024 + 1),
    }),
    transcribe: async () => { transcribeCalls += 1; return { text: 'нет' } },
    onChange: () => {},
  })
  await session.start('open:a', null)
  assert.equal(await session.stop(), false)
  assert.equal(session.snapshot().phase, 'error')
  assert.equal(session.snapshot().errorKind, 'too-large')
  assert.equal(transcribeCalls, 0)
})

test('dispose during capture is silent and leaves no result', async () => {
  const client = await loadClient()
  const results = []
  let recorder
  let changes = 0
  const session = new client.DictationSession({
    createRecorder: (callbacks) => {
      recorder = sessionRecorder(client, callbacks)
      return recorder
    },
    onResult: payload => results.push(payload),
    onChange: () => { changes += 1 },
  })
  await session.start('open:a', null)
  const before = changes
  await session.dispose()
  assert.equal(changes, before, 'dispose не должен менять состояние')
  assert.equal(session.snapshot().phase, 'recording', 'состояние остаётся прежним для размонтированного компонента')
  assert.ok(recorder.disposes >= 1)
  assert.equal(results.length, 0)
})
