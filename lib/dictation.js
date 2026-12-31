/**
 * Диктовка в карточках: Host-маршруты к штатному сервису DSH `speechToText`.
 *
 * Аудио приходит как JSON с каноническим WAV 16 кГц/моно/PCM16 в base64, проверяется здесь
 * (base64, заголовок, размер, длительность) и передаётся выбранному пользователем провайдеру
 * через `resolve()`/`transcribe()`. Аудио и текст не пишутся на диск и не логируются.
 */

/** Лимиты, совпадающие с контроллером DSH по умолчанию. */
export const DICTATION_LIMITS = Object.freeze({
  maxDurationSeconds: 120,
  maxAudioBytes: 4 * 1024 * 1024,
  sampleRate: 16000,
  channels: 1,
  bitsPerSample: 16,
})

/** Предел тела JSON: base64 от максимального аудио плюс небольшой запас на оболочку. */
export const DICTATION_BODY_LIMIT = Math.ceil(DICTATION_LIMITS.maxAudioBytes / 3) * 4 + 8192

export const DICTATION_STATUS_PATH = '/plugins/dsh-learning/dictation'
export const DICTATION_TRANSCRIBE_PATH = '/plugins/dsh-learning/dictation/transcribe'

const RECORDABLE_PHASES = new Set(['ready', 'standby', 'waking'])

const SERVICE_UNAVAILABLE = 'Диктовка недоступна: в DSH не подключён сервис распознавания речи (speechToText).'
const SERVICE_BROKEN = 'Диктовка недоступна: не удалось получить состояние сервиса распознавания речи.'
const NO_PROVIDERS = 'Диктовка недоступна: в DSH не зарегистрирован ни один провайдер распознавания речи.'

/** Ошибка маршрута с HTTP-статусом и машинным кодом для клиента. */
export class DictationError extends Error {
  constructor(status, code, message) {
    super(message)
    this.name = 'DictationError'
    this.status = status
    this.code = code
  }
}

const invalidWave = () => new DictationError(400, 'audio',
  'Некорректный формат записи: ожидается WAV 16 кГц, моно, PCM16.')

const oversized = () => new DictationError(413, 'audio-size',
  'Запись слишком большая: максимум 4 МиБ.')

/** Копия лимитов для ответа клиенту. */
export function dictationLimits() {
  return { ...DICTATION_LIMITS }
}

/**
 * Декодировать base64 и проверить каноничность и размер.
 * @param encoded - строка base64 без data-URL префикса.
 * @param limits - лимиты аудио.
 * @returns декодированные байты.
 */
export function decodeDictationBase64(encoded, limits = DICTATION_LIMITS) {
  if (typeof encoded !== 'string' || encoded.length === 0) {
    throw new DictationError(400, 'audio', 'Не передана запись для распознавания.')
  }
  if (encoded.length > Math.ceil(limits.maxAudioBytes / 3) * 4) throw oversized()
  if (encoded.length % 4 !== 0) {
    throw new DictationError(400, 'audio', 'Некорректная кодировка записи (ожидается base64).')
  }
  const audio = Buffer.from(encoded, 'base64')
  if (audio.length === 0 || audio.toString('base64') !== encoded) {
    throw new DictationError(400, 'audio', 'Некорректная кодировка записи (ожидается base64).')
  }
  if (audio.length > limits.maxAudioBytes) throw oversized()
  return audio
}

/**
 * Проверить канонический WAV и вернуть длительность.
 * @param audio - декодированные байты WAV.
 * @param limits - лимиты размера и длительности.
 * @returns длительность в секундах.
 */
export function validateDictationWave(audio, limits = DICTATION_LIMITS) {
  const data = Buffer.isBuffer(audio) ? audio : Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength)
  if (data.length > limits.maxAudioBytes) throw oversized()
  const bytesPerSample = limits.bitsPerSample / 8
  const blockAlign = limits.channels * bytesPerSample
  if (data.length < 46 || data.toString('ascii', 0, 4) !== 'RIFF'
    || data.toString('ascii', 8, 12) !== 'WAVE' || data.toString('ascii', 12, 16) !== 'fmt '
    || data.readUInt32LE(16) !== 16 || data.readUInt16LE(20) !== 1 || data.readUInt16LE(22) !== limits.channels
    || data.readUInt32LE(24) !== limits.sampleRate
    || data.readUInt32LE(28) !== limits.sampleRate * blockAlign
    || data.readUInt16LE(32) !== blockAlign || data.readUInt16LE(34) !== limits.bitsPerSample
    || data.toString('ascii', 36, 40) !== 'data' || data.readUInt32LE(4) !== data.length - 8
    || data.readUInt32LE(40) !== data.length - 44 || (data.length - 44) % blockAlign !== 0) {
    throw invalidWave()
  }
  const seconds = (data.length - 44) / (limits.sampleRate * blockAlign)
  if (seconds > limits.maxDurationSeconds) {
    throw new DictationError(400, 'audio-long', `Запись слишком длинная: максимум ${limits.maxDurationSeconds} с.`)
  }
  return seconds
}

/**
 * Получить сервис `speechToText` опционально, не требуя его в inject.
 * @param ctx - Host-контекст плагина.
 * @returns сервис или null.
 */
export function speechServiceOf(ctx) {
  try {
    if (typeof ctx?.get === 'function') return ctx.get('speechToText') ?? null
    return ctx?.speechToText ?? null
  } catch {
    return null
  }
}

function sanitizeProvider(provider) {
  if (!provider || typeof provider !== 'object') return null
  if (typeof provider.id !== 'string' || !provider.id) return null
  const phase = typeof provider.preparation?.phase === 'string' ? provider.preparation.phase : 'unavailable'
  return {
    id: provider.id,
    name: typeof provider.name === 'string' && provider.name ? provider.name : provider.id,
    location: provider.location === 'host-local' ? 'host-local' : 'cloud',
    languages: Array.isArray(provider.languages)
      ? provider.languages.filter(code => typeof code === 'string' && code) : [],
    phase,
  }
}

function russianInfo(selected) {
  const languages = selected?.languages ?? []
  const listed = languages.includes('ru')
  const automatic = languages.includes('auto')
  let note = ''
  if (selected) {
    if (listed) note = 'Русский язык заявлен выбранным провайдером.'
    else if (automatic) note = 'Русский язык явно не заявлен выбранным провайдером: используется автоопределение.'
    else note = 'Выбранный провайдер не заявляет русский язык.'
  }
  return { listed, automatic, note }
}

function privacyOf(selected) {
  if (!selected) return null
  return selected.location === 'cloud' ? 'cloud' : 'local'
}

function plainStatus(available, code, message) {
  return {
    available,
    ready: false,
    code,
    message,
    privacy: null,
    russian: { listed: false, automatic: false, note: '' },
    selected: null,
    selection: null,
    providers: [],
    limits: dictationLimits(),
  }
}

/**
 * Собрать состояние готовности диктовки из `speechToText.snapshot()`.
 * Никогда не бросает: отсутствие или поломка сервиса превращаются в понятную причину.
 * @param service - сервис `speechToText` или null.
 * @returns безопасное для клиента описание состояния.
 */
export function dictationStatus(service) {
  if (!service || typeof service.snapshot !== 'function') return plainStatus(false, 'service', SERVICE_UNAVAILABLE)
  let snapshot
  try {
    snapshot = service.snapshot()
  } catch {
    return plainStatus(false, 'service', SERVICE_BROKEN)
  }
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.providers)) {
    return plainStatus(false, 'service', SERVICE_BROKEN)
  }
  const providers = snapshot.providers.map(sanitizeProvider).filter(Boolean)
  if (providers.length === 0) return plainStatus(false, 'no-provider', NO_PROVIDERS)
  const selection = snapshot.selection && typeof snapshot.selection === 'object'
    ? {
      mode: snapshot.selection.mode === 'explicit' ? 'explicit' : 'auto',
      providerId: typeof snapshot.selection.providerId === 'string' ? snapshot.selection.providerId : '',
      language: typeof snapshot.selection.language === 'string' && snapshot.selection.language
        ? snapshot.selection.language : 'auto',
    }
    : { mode: 'auto', providerId: '', language: 'auto' }
  const selected = providers.find(provider => provider.id === selection.providerId) ?? null
  const base = {
    ...plainStatus(true, 'ok', ''),
    providers,
    selection: { mode: selection.mode, providerId: selection.providerId, language: selection.language },
    selected,
    privacy: privacyOf(selected),
    russian: russianInfo(selected),
  }
  if (!selected) {
    return {
      ...base,
      code: 'provider-missing',
      message: `Выбранный провайдер распознавания недоступен: ${selection.providerId || 'не выбран'}.`,
    }
  }
  const name = selected.name
  if (RECORDABLE_PHASES.has(selected.phase)) {
    const where = selected.location === 'cloud'
      ? `аудио отправляется в облачный сервис «${name}»`
      : 'аудио распознаётся локально на этом компьютере'
    return { ...base, ready: true, code: 'ok', message: `Распознавание: «${name}» — ${where}.` }
  }
  if (selected.phase === 'unavailable') {
    if (selected.location === 'cloud') {
      return {
        ...base, code: 'sign-in',
        message: `Выбранный провайдер «${name}» требует входа в аккаунт DeepSeek или API-ключа. Настройте голосовой ввод в DSH.`,
      }
    }
    return { ...base, code: 'unavailable', message: `Выбранный провайдер «${name}» недоступен. Проверьте голосовой ввод в DSH.` }
  }
  if (selected.phase === 'unprepared') {
    return {
      ...base, code: 'prepare',
      message: `Выбранный провайдер «${name}» ещё не подготовлен. Подготовьте его в настройках голосового ввода DSH.`,
    }
  }
  if (selected.phase === 'failed') {
    return {
      ...base, code: 'failed',
      message: `Подготовка провайдера «${name}» завершилась ошибкой. Проверьте голосовой ввод в DSH.`,
    }
  }
  if (selected.phase === 'cancelled') {
    return {
      ...base, code: 'prepare',
      message: `Подготовка провайдера «${name}» отменена. Подготовьте его в настройках голосового ввода DSH.`,
    }
  }
  return { ...base, code: 'wait', message: `Провайдер «${name}» готовится. Подождите и повторите.` }
}

function httpError(status, code, message) {
  return new DictationError(status, code, message)
}

async function readJsonBody(req, limit = DICTATION_BODY_LIMIT) {
  const chunks = []
  let size = 0
  try {
    for await (const chunk of req) {
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buffer.length
      if (size > limit) {
        throw httpError(413, 'audio-size', 'Запись слишком большая: максимум 4 МиБ.')
      }
      chunks.push(buffer)
    }
  } catch (error) {
    if (error?.status) throw error
    throw httpError(400, 'body', 'Не удалось прочитать тело запроса.')
  }
  if (size === 0) throw httpError(400, 'body', 'Пустое тело запроса.')
  let value
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw httpError(400, 'body', 'Некорректный JSON в теле запроса.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw httpError(400, 'body', 'Ожидается JSON-объект.')
  }
  return value
}

const PROVIDER_ERROR_MESSAGES = {
  'sign-in-required': 'Выбранный провайдер требует входа в аккаунт DeepSeek или API-ключа.',
  'api-key-invalid': 'API-ключ распознавания отклонён. Проверьте ключ в настройках DSH.',
  'rate-limited': 'Сервис распознавания ограничил частоту запросов. Повторите позже.',
  'quota-exceeded': 'Исчерпана квота распознавания. Проверьте лимиты провайдера.',
  'invalid-audio': 'Сервис распознавания не принял аудио. Повторите запись.',
  'service-unavailable': 'Сервис распознавания временно недоступен. Повторите позже.',
  timeout: 'Сервис распознавания не ответил вовремя. Повторите попытку.',
  'service-error': 'Сервис распознавания вернул ошибку. Повторите попытку.',
}

function providerFailure(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  return PROVIDER_ERROR_MESSAGES[code] ?? 'Не удалось распознать речь. Повторите попытку.'
}

function guardResponse(res) {
  return res && !res.writableEnded && !res.destroyed
}

function sendJson(res, status, body) {
  if (!guardResponse(res)) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** Маршрут `GET /plugins/dsh-learning/dictation`: готовность выбранного провайдера и лимиты. */
export function dictationRoute(ctx) {
  return {
    kind: 'exact', path: DICTATION_STATUS_PATH,
    async handler(req, res) {
      try {
        if (req.method !== 'GET') {
          return sendJson(res, 405, { error: 'Метод не поддерживается', code: 'method' })
        }
        return sendJson(res, 200, dictationStatus(speechServiceOf(ctx)))
      } catch {
        return sendJson(res, 500, { error: 'Не удалось получить состояние диктовки', code: 'dictation' })
      }
    },
  }
}

/** Маршрут `POST /plugins/dsh-learning/dictation/transcribe`: проверка и распознавание WAV. */
export function dictationTranscribeRoute(ctx) {
  return {
    kind: 'exact', path: DICTATION_TRANSCRIBE_PATH,
    async handler(req, res) {
      let controller = null
      const abort = () => {
        if (controller && !controller.signal.aborted) controller.abort()
      }
      const onClose = () => {
        if (!res?.writableEnded) abort()
      }
      try {
        if (req.method !== 'POST') {
          return sendJson(res, 405, { error: 'Метод не поддерживается', code: 'method' })
        }
        const service = speechServiceOf(ctx)
        const status = dictationStatus(service)
        if (!status.available) {
          return sendJson(res, 503, { error: status.message, code: 'service' })
        }
        if (!status.ready) {
          return sendJson(res, 503, { error: status.message, code: 'provider', reason: status.code })
        }
        controller = new AbortController()
        if (typeof req.on === 'function') req.on('aborted', abort)
        if (typeof res.on === 'function') res.on('close', onClose)
        const body = await readJsonBody(req)
        if (controller.signal.aborted) {
          return sendJson(res, 499, { error: 'Распознавание отменено.', code: 'cancelled' })
        }
        const audio = decodeDictationBase64(body.audioBase64)
        validateDictationWave(audio)
        // Выбор пользователя (провайдер и язык) применяется сервисом; переопределять его не принимаем.
        const spec = service.resolve({ audio })
        const transcript = await service.transcribe(spec, controller.signal)
        if (controller.signal.aborted) {
          return sendJson(res, 499, { error: 'Распознавание отменено.', code: 'cancelled' })
        }
        if (!transcript || typeof transcript.text !== 'string') {
          return sendJson(res, 502, { error: 'Не удалось распознать речь. Повторите попытку.', code: 'transcription' })
        }
        return sendJson(res, 200, {
          text: transcript.text,
          audioSeconds: Number.isFinite(transcript.audioSeconds) ? transcript.audioSeconds : 0,
          inferenceSeconds: Number.isFinite(transcript.inferenceSeconds) ? transcript.inferenceSeconds : 0,
        })
      } catch (error) {
        if (controller?.signal.aborted) {
          return sendJson(res, 499, { error: 'Распознавание отменено.', code: 'cancelled' })
        }
        if (error instanceof DictationError) {
          return sendJson(res, error.status, { error: error.message, code: error.code })
        }
        return sendJson(res, 502, { error: providerFailure(error), code: 'transcription' })
      } finally {
        if (typeof req.off === 'function') req.off('aborted', abort)
        if (typeof res.off === 'function') res.off('close', onClose)
      }
    },
  }
}
