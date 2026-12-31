window.__ModuleLoader__.load({
  id: 'dsh-learning',
  factory(require) {

    const React = require('react')
    const h = React.createElement
    const DONT_KNOW = 'Не знаю'
    // cwd из ответа dashboard приходит как есть, а SSE-событие — нормализованным сервером.
    // Приводим оба варианта к одному ключу: разделители, хвостовой слеш и регистр не важны.
    const workspacePathKey = value => typeof value === 'string'
      ? value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() : ''

    function createLiveUpdates(options = {}) {
      const {
        EventSource: Source = globalThis.EventSource,
        debounceMs = 250,
      } = options
      const schedule = options.setTimeout ?? globalThis.setTimeout
      const unschedule = options.clearTimeout ?? globalThis.clearTimeout
      const listeners = new Set()
      let source = null
      let timer = null
      let pending = []
      let manualRefresh = false
      let closed = false

      const publish = () => {
        timer = null
        if (closed) return
        const update = { manualRefresh, events: pending }
        pending = []
        manualRefresh = false
        for (const listener of [...listeners]) listener(update)
      }
      const scheduleFlush = () => {
        if (closed) return
        if (timer !== null) unschedule(timer)
        timer = schedule(publish, debounceMs)
      }
      if (typeof Source === 'function') {
        try {
          source = new Source('/plugins/dsh-learning/events')
          source.onmessage = event => {
            if (closed) return
            let data
            try { data = JSON.parse(event.data) } catch { return }
            if (data?.type === 'schedule') {
              pending.push({ type: 'schedule' })
              scheduleFlush()
              return
            }
            if (typeof data?.sessionId !== 'string' || !data.sessionId) return
            if (typeof data?.tool !== 'string' || !data.tool.startsWith('learn_')) return
            const update = { sessionId: data.sessionId, tool: data.tool }
            if (typeof data.cwd === 'string' && data.cwd) update.cwd = data.cwd
            pending.push(update)
            scheduleFlush()
          }
        } catch {
          source = null
        }
      }
      const subscribe = listener => {
        if (closed) return () => {}
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      }
      return {
        subscribe,
        subscribeSession(sessionId, listener) {
          return subscribe(update => {
            if (update.manualRefresh || update.events.some(event => event.sessionId === sessionId)) listener(update)
          })
        },
        subscribeWorkspace(cwd, listener) {
          const key = workspacePathKey(cwd)
          return subscribe(update => {
            if (update.manualRefresh || (key !== '' && update.events.some(event =>
              event.type === 'schedule'
              || (typeof event.cwd === 'string' && workspacePathKey(event.cwd) === key)))) listener(update)
          })
        },
        refresh() {
          if (closed) return
          manualRefresh = true
          scheduleFlush()
        },
        close() {
          if (closed) return
          closed = true
          if (timer !== null) unschedule(timer)
          timer = null
          pending = []
          manualRefresh = false
          listeners.clear()
          try { source?.close() } catch {}
          source = null
        },
      }
    }

    function learningQuestionId(id) {
      if (typeof id !== 'string' || !id.startsWith('learn:')) return null
      if (id === 'learn:thoughts') return { kind: 'thoughts', key: '' }
      const match = /^learn:(answer|confidence)(?::(.*))?$/.exec(id)
      return match ? { kind: match[1], key: match[2] ?? '' } : null
    }

    function learningQuestionForm(questions) {
      if (!Array.isArray(questions) || questions.length === 0) return null
      const answerEntries = new Map()
      const confidences = new Map()
      let thoughts = null
      for (const q of questions) {
        const part = learningQuestionId(q?.id)
        if (!part) return null
        if (part.kind === 'thoughts') {
          if (thoughts) return null
          thoughts = q
          continue
        }
        if (part.kind === 'answer') {
          if (answerEntries.has(part.key)) return null
          let kind = 'open'
          if (q.options !== undefined && q.options !== null) {
            if (!Array.isArray(q.options)) return null
            if (q.options.length > 0) {
              if (q.options.some(option => !option || typeof option.label !== 'string' || !option.label.trim())) return null
              kind = 'choice'
            }
          }
          answerEntries.set(part.key, { question: q, kind })
          continue
        }
        if (confidences.has(part.key)) return null
        confidences.set(part.key, q)
      }
      if (answerEntries.size === 0 || confidences.size !== answerEntries.size) return null
      const items = []
      for (const [key, entry] of answerEntries) {
        const confidence = confidences.get(key)
        if (!confidence) return null
        items.push({ key, kind: entry.kind, answer: entry.question, confidence })
      }
      return { items, thoughts }
    }

    function selectLearningQuestion(owner) {
      const pending = owner?.pendingInteraction
      if (!pending || typeof pending !== 'object') return null
      if (typeof pending.key !== 'string' || !pending.key) return null
      if (typeof pending.answer !== 'function') return null
      if (typeof pending.subscribe !== 'function') return null
      if (typeof pending.getSnapshot !== 'function') return null
      try {
        const snapshot = pending.getSnapshot()
        if (!snapshot || typeof snapshot !== 'object') return null
      } catch {
        return null
      }
      return learningQuestionForm(pending.questions) ? pending : null
    }

    function initialLearningDraft(questions) {
      const form = learningQuestionForm(questions)
      if (!form) return null
      const draft = {}
      for (const item of form.items) {
        draft[item.answer.id] = item.kind === 'open' ? '' : { selected: null, custom: '' }
        draft[item.confidence.id] = null
      }
      if (form.thoughts) draft[form.thoughts.id] = ''
      return draft
    }

    function buildLearningAnswer(questions, values) {
      const form = learningQuestionForm(questions)
      if (!form) return null
      const byId = new Map()
      for (const item of form.items) {
        const answerId = item.answer.id
        if (item.kind === 'open') {
          const text = typeof values?.[answerId] === 'string' ? values[answerId] : ''
          if (!text.trim()) return null
          byId.set(answerId, { id: answerId, selected: [], custom: text })
        } else {
          const value = values?.[answerId]
          const custom = typeof value?.custom === 'string' ? value.custom : ''
          if (custom.trim()) {
            byId.set(answerId, { id: answerId, selected: [], custom })
          } else {
            const selected = typeof value?.selected === 'string' ? value.selected : null
            if (!selected || !item.answer.options.some(option => option.label === selected)) return null
            byId.set(answerId, { id: answerId, selected: [selected] })
          }
        }
        const confidenceId = item.confidence.id
        const confidence = normalizeConfidence(values?.[confidenceId])
        byId.set(confidenceId, {
          id: confidenceId, selected: [],
          ...(confidence === null ? {} : { custom: String(confidence) }),
        })
      }
      if (form.thoughts) {
        const text = typeof values?.[form.thoughts.id] === 'string' ? values[form.thoughts.id] : ''
        byId.set(form.thoughts.id, {
          id: form.thoughts.id, selected: [], ...(text.trim() ? { custom: text } : {}),
        })
      }
      const answers = questions.map(q => byId.get(q.id))
      if (answers.some(answer => !answer)) return null
      return { answers }
    }

    function normalizeConfidence(raw) {
      if (raw === undefined || raw === null) return null
      if (typeof raw === 'number') {
        return Number.isInteger(raw) && raw >= 0 && raw <= 100 ? raw : null
      }
      if (typeof raw !== 'string') return null
      const match = raw.trim().match(/^(\d{1,3})\s*%?$/)
      if (!match) return null
      const numeric = Number(match[1])
      return numeric <= 100 ? numeric : null
    }

    const LEARNING_DRAFT_PREFIX = 'dsh-learning:draft:'
    const LEARNING_DRAFT_VERSION = 2
    function browserStorage() {
      try { return globalThis.localStorage ?? null } catch { return null }
    }
    function learningDraftKey(pendingKey) {
      return LEARNING_DRAFT_PREFIX + pendingKey
    }
    function learningQuestionSignature(questions) {
      return JSON.stringify(questions.map(q => ({
        id: q.id,
        header: q.header ?? '',
        question: q.question ?? '',
        options: Array.isArray(q.options) ? q.options.map(option => option.label).sort() : [],
        multiSelect: Boolean(q.multiSelect),
      })))
    }
    function saveLearningDraft(pendingKey, questions, values, storage = browserStorage()) {
      if (!storage) return false
      try {
        storage.setItem(learningDraftKey(pendingKey), JSON.stringify({
          version: LEARNING_DRAFT_VERSION,
          signature: learningQuestionSignature(questions),
          values,
        }))
        return true
      } catch {
        return false
      }
    }
    function restoreLearningDraft(questions, saved) {
      const form = learningQuestionForm(questions)
      if (!form || !saved || typeof saved !== 'object' || Array.isArray(saved)) return null
      const restored = initialLearningDraft(questions)
      for (const item of form.items) {
        const answerId = item.answer.id
        if (item.kind === 'open') {
          if (typeof saved[answerId] === 'string') restored[answerId] = saved[answerId]
        } else {
          const entry = saved[answerId]
          if (entry && typeof entry === 'object') {
            const selected = typeof entry.selected === 'string' ? entry.selected : null
            const custom = typeof entry.custom === 'string' ? entry.custom : ''
            restored[answerId] = {
              selected: selected && item.answer.options.some(option => option.label === selected) ? selected : null,
              custom,
            }
          }
        }
        restored[item.confidence.id] = normalizeConfidence(saved[item.confidence.id])
      }
      if (form.thoughts && typeof saved[form.thoughts.id] === 'string') restored[form.thoughts.id] = saved[form.thoughts.id]
      return restored
    }
    function learningDraftHasInput(questions, values) {
      const form = learningQuestionForm(questions)
      if (!form) return false
      for (const item of form.items) {
        const value = values?.[item.answer.id]
        if (item.kind === 'open') {
          if (typeof value === 'string' && value.trim()) return true
        } else if (value?.selected || (typeof value?.custom === 'string' && value.custom.trim())) {
          return true
        }
        if (normalizeConfidence(values?.[item.confidence.id]) !== null) return true
      }
      return Boolean(form.thoughts && typeof values?.[form.thoughts.id] === 'string'
        && values[form.thoughts.id].trim())
    }
    function readLearningDraft(pendingKey, questions, storage = browserStorage()) {
      if (!storage) return null
      let stored
      try {
        stored = storage.getItem(learningDraftKey(pendingKey))
      } catch {
        return null
      }
      if (stored === null) return null
      let saved
      try {
        saved = JSON.parse(stored)
      } catch {
        clearLearningDraft(pendingKey, storage)
        return null
      }
      if (!saved || saved.version !== LEARNING_DRAFT_VERSION || saved.signature !== learningQuestionSignature(questions)) {
        clearLearningDraft(pendingKey, storage)
        return null
      }
      const restored = restoreLearningDraft(questions, saved.values)
      if (!restored) clearLearningDraft(pendingKey, storage)
      return restored
    }
    function clearLearningDraft(pendingKey, storage = browserStorage()) {
      if (!storage) return
      try { storage.removeItem(learningDraftKey(pendingKey)) } catch { /* хранилище недоступно */ }
    }

    // Диктовка в полях карточки: запись в браузере → WAV 16 кГц/моно/PCM16 → наш Host-маршрут.
    const DICTATION_LIMITS = Object.freeze({
      maxDurationSeconds: 120,
      maxAudioBytes: 4 * 1024 * 1024,
      sampleRate: 16000,
    })
    const DICTATION_STATUS_URL = '/plugins/dsh-learning/dictation'
    const DICTATION_TRANSCRIBE_URL = '/plugins/dsh-learning/dictation/transcribe'
    const DICTATION_ERROR_MESSAGES = {
      unavailable: 'Запись недоступна: браузер не поддерживает MediaRecorder или Web Audio.',
      permission: 'Доступ к микрофону запрещён. Разрешите микрофон в браузере и системе или введите текст вручную.',
      'device-missing': 'Микрофон не найден. Подключите устройство или введите текст вручную.',
      'device-busy': 'Микрофон занят другим приложением или недоступен. Введите текст вручную.',
      empty: 'Запись пустая. Начните заново и говорите ближе к микрофону.',
      cancelled: 'Запись отменена.',
      interrupted: 'Запись прервана: микрофон отключён. Проверьте устройство и повторите.',
      'too-long': 'Достигнут предел длительности записи — 120 секунд.',
      'too-large': 'Запись превышает лимит 4 МиБ. Сократите её и повторите.',
      'no-speech': 'Речь не распознана. Попробуйте ещё раз.',
      server: 'Не удалось распознать речь. Повторите попытку.',
      provider: 'Выбранный провайдер распознавания не готов. Подготовьте его в настройках голосового ввода DSH.',
      service: 'Диктовка недоступна: сервис распознавания речи не подключён.',
      recording: 'Не удалось записать звук. Повторите попытку.',
    }
    function dictationErrorMessage(kind) {
      return DICTATION_ERROR_MESSAGES[kind] ?? DICTATION_ERROR_MESSAGES.recording
    }
    class DictationRecordingError extends Error {
      constructor(kind, message) {
        super(message ?? dictationErrorMessage(kind))
        this.name = 'DictationRecordingError'
        this.kind = kind
      }
    }
    class DictationRequestError extends Error {
      constructor(kind, message) {
        super(message ?? dictationErrorMessage(kind))
        this.name = 'DictationRequestError'
        this.kind = kind
      }
    }
    function dictationField(fieldKey) {
      if (typeof fieldKey !== 'string') return null
      const match = /^(open|custom|thoughts):(.+)$/.exec(fieldKey)
      return match ? { part: match[1], id: match[2] } : null
    }
    function dictationFieldKey(part, id) {
      return `${part}:${id}`
    }
    function dictationFieldText(values, fieldKey) {
      const field = dictationField(fieldKey)
      if (!field) return ''
      if (field.part === 'custom') {
        const entry = values?.[field.id]
        return typeof entry?.custom === 'string' ? entry.custom : ''
      }
      return typeof values?.[field.id] === 'string' ? values[field.id] : ''
    }
    function dictationInsertText(existing, selection, text) {
      const value = typeof existing === 'string' ? existing : ''
      const index = (raw, fallback) => Number.isFinite(raw)
        ? Math.max(0, Math.min(value.length, Math.trunc(raw))) : fallback
      const rawStart = selection?.start ?? selection?.selectionStart
      const rawEnd = selection?.end ?? selection?.selectionEnd
      let start = index(rawStart, value.length)
      let end = index(rawEnd, start)
      if (end < start) [start, end] = [end, start]
      if (typeof text !== 'string' || text.length === 0) {
        return { value, selectionStart: start, selectionEnd: end }
      }
      const caret = start + text.length
      return {
        value: value.slice(0, start) + text + value.slice(end),
        selectionStart: caret,
        selectionEnd: caret,
      }
    }
    function dictationApplyText(values, fieldKey, selection, text) {
      const field = dictationField(fieldKey)
      if (!field) return null
      const base = values && typeof values === 'object' && !Array.isArray(values) ? values : {}
      const inserted = dictationInsertText(dictationFieldText(base, fieldKey), selection, text)
      const next = { ...base }
      if (field.part === 'custom') next[field.id] = { selected: null, custom: inserted.value }
      else next[field.id] = inserted.value
      return {
        values: next,
        caret: { start: inserted.selectionStart, end: inserted.selectionEnd },
      }
    }
    function dictationEnvironment(scope = globalThis) {
      if (scope?.isSecureContext === false) {
        return { available: false, reason: 'insecure',
          message: 'Диктовка в браузере доступна только по HTTPS или на localhost. Введите текст вручную.' }
      }
      if (typeof scope?.navigator?.mediaDevices?.getUserMedia !== 'function') {
        return { available: false, reason: 'no-media',
          message: 'Браузер не предоставляет доступ к микрофону. Введите текст вручную.' }
      }
      if (typeof scope?.MediaRecorder !== 'function') {
        return { available: false, reason: 'no-recorder',
          message: 'Браузер не поддерживает запись звука (MediaRecorder). Введите текст вручную.' }
      }
      if (typeof scope?.AudioContext !== 'function' || typeof scope?.OfflineAudioContext !== 'function') {
        return { available: false, reason: 'no-audio',
          message: 'Браузер не поддерживает Web Audio. Введите текст вручную.' }
      }
      return { available: true, reason: 'ok', message: '' }
    }
    function dictationEncodeWave(samples) {
      const bytes = new Uint8Array(44 + samples.length * 2)
      const view = new DataView(bytes.buffer)
      const text = (at, value) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i) }
      text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true)
      text(8, 'WAVE'); text(12, 'fmt ')
      view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
      view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
      view.setUint16(32, 2, true); view.setUint16(34, 16, true)
      text(36, 'data'); view.setUint32(40, samples.length * 2, true)
      for (let i = 0; i < samples.length; i++) {
        const value = Math.max(-1, Math.min(1, Number(samples[i]) || 0))
        view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
      }
      return bytes
    }
    function dictationBase64(bytes) {
      if (typeof btoa !== 'function') throw new DictationRecordingError('unavailable')
      let text = ''
      for (let i = 0; i < bytes.length; i += 8192) {
        text += String.fromCharCode(...bytes.subarray(i, i + 8192))
      }
      return btoa(text)
    }
    function dictationAudioProblem(bytes) {
      if (!(bytes instanceof Uint8Array)) return 'recording'
      if (bytes.length > DICTATION_LIMITS.maxAudioBytes) return 'too-large'
      const seconds = bytes.length >= 44 ? (bytes.length - 44) / (DICTATION_LIMITS.sampleRate * 2) : 0
      if (seconds > DICTATION_LIMITS.maxDurationSeconds) return 'too-long'
      return null
    }
    function formatDictationTime(ms) {
      const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
      const minutes = Math.floor(total / 60)
      const seconds = total % 60
      return `${minutes}:${String(seconds).padStart(2, '0')}`
    }
    function dictationStatusNotice(status) {
      if (!status || typeof status !== 'object') return ''
      const parts = []
      if (typeof status.message === 'string' && status.message) parts.push(status.message)
      if (status.ready === true && status.russian && typeof status.russian.note === 'string'
        && status.russian.note) parts.push(status.russian.note)
      return parts.join(' ')
    }
    function normalizeDictationSelection(selection) {
      if (!selection || typeof selection !== 'object') return null
      if (!Number.isFinite(selection.start)) return null
      const start = Math.trunc(selection.start)
      const end = Number.isFinite(selection.end) ? Math.trunc(selection.end) : start
      return { start, end }
    }

    /** Запись с микрофона: MediaRecorder + Web Audio → канонический WAV 16 кГц/моно/PCM16. */
    class DictationRecorder {
      constructor(options = {}) {
        this.options = options
        this.maxDurationSeconds = options.maxDurationSeconds ?? DICTATION_LIMITS.maxDurationSeconds
        this.onLimit = typeof options.onLimit === 'function' ? options.onLimit : null
        this.onInterrupt = typeof options.onInterrupt === 'function' ? options.onInterrupt : null
        this.stream = null
        this.recorder = null
        this.context = null
        this.chunks = []
        this.lifetime = new AbortController()
        this.disposal = null
        this.limitTimer = null
        this.schedule = options.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms))
        this.unschedule = options.clearTimeout ?? (id => globalThis.clearTimeout(id))
      }
      async start() {
        const mediaDevices = this.options.mediaDevices ?? globalThis.navigator?.mediaDevices
        const MediaRecorderCtor = this.options.MediaRecorder ?? globalThis.MediaRecorder
        const AudioContextCtor = this.options.AudioContext ?? globalThis.AudioContext
        if (typeof mediaDevices?.getUserMedia !== 'function' || typeof MediaRecorderCtor !== 'function'
          || typeof AudioContextCtor !== 'function') {
          throw new DictationRecordingError('unavailable')
        }
        let stream
        try {
          stream = await mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true }, video: false,
          })
        } catch (error) {
          const name = error?.name
          if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
            throw new DictationRecordingError('permission')
          }
          if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
            throw new DictationRecordingError('device-missing')
          }
          if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
            throw new DictationRecordingError('device-busy')
          }
          throw new DictationRecordingError('recording')
        }
        if (this.lifetime.signal.aborted) {
          for (const track of stream?.getTracks?.() ?? []) { try { track.stop() } catch { /* уже остановлен */ } }
          throw new DictationRecordingError('cancelled')
        }
        this.stream = stream
        try {
          this.context = new AudioContextCtor()
          for (const track of stream?.getTracks?.() ?? []) {
            track.addEventListener?.('ended', () => this.interrupted(), { signal: this.lifetime.signal })
          }
          this.recorder = new MediaRecorderCtor(stream)
          this.recorder.ondataavailable = event => {
            if (!this.lifetime.signal.aborted && event?.data?.size > 0) this.chunks.push(event.data)
          }
          this.recorder.onerror = () => this.interrupted()
          this.recorder.start()
          this.limitTimer = this.schedule(() => {
            this.limitTimer = null
            if (this.lifetime.signal.aborted) return
            try { this.onLimit?.() } catch { /* ошибка обработчика не ломает запись */ }
          }, this.maxDurationSeconds * 1000)
        } catch (error) {
          await this.dispose().catch(() => {})
          if (error instanceof DictationRecordingError) throw error
          throw new DictationRecordingError('recording')
        }
      }
      interrupted() {
        if (this.lifetime.signal.aborted) return
        void this.dispose().catch(() => {})
        try { this.onInterrupt?.(new DictationRecordingError('interrupted')) } catch { /* обработчик */ }
      }
      async stop(maxDurationSeconds = this.maxDurationSeconds) {
        const recorder = this.recorder
        const context = this.context
        if (!recorder || !context || recorder.state !== 'recording') {
          await this.dispose().catch(() => {})
          throw new DictationRecordingError('empty')
        }
        try {
          await new Promise((resolve, reject) => {
            recorder.onstop = () => resolve()
            recorder.onerror = () => reject(new DictationRecordingError('empty'))
            try { recorder.stop() } catch { reject(new DictationRecordingError('empty')) }
          })
          for (const track of this.stream?.getTracks?.() ?? []) { try { track.stop() } catch { /* уже */ } }
          this.lifetime.signal.throwIfAborted()
          const BlobCtor = this.options.Blob ?? globalThis.Blob
          if (typeof BlobCtor !== 'function') throw new DictationRecordingError('unavailable')
          const blob = new BlobCtor(this.chunks, { type: recorder.mimeType ?? '' })
          if (!(blob.size > 0)) throw new DictationRecordingError('empty')
          const decoded = await context.decodeAudioData(await blob.arrayBuffer())
          this.lifetime.signal.throwIfAborted()
          if (!decoded || !(decoded.duration > 0)) throw new DictationRecordingError('empty')
          const OfflineContext = this.options.OfflineAudioContext ?? globalThis.OfflineAudioContext
          if (typeof OfflineContext !== 'function') throw new DictationRecordingError('unavailable')
          const frames = Math.max(1, Math.floor(Math.min(decoded.duration, maxDurationSeconds)
            * DICTATION_LIMITS.sampleRate))
          const offline = new OfflineContext(1, frames, DICTATION_LIMITS.sampleRate)
          const source = offline.createBufferSource()
          source.buffer = decoded
          source.connect(offline.destination)
          source.start()
          const rendered = await offline.startRendering()
          this.lifetime.signal.throwIfAborted()
          return dictationEncodeWave(rendered.getChannelData(0))
        } catch (error) {
          if (this.lifetime.signal.aborted) throw new DictationRecordingError('cancelled')
          if (error instanceof DictationRecordingError) throw error
          throw new DictationRecordingError('recording')
        } finally {
          await this.dispose().catch(() => {})
        }
      }
      dispose() {
        if (!this.disposal) {
          let resolve
          let reject
          const promise = new Promise((res, rej) => { resolve = res; reject = rej })
          this.disposal = promise
          this.release().then(resolve, reject)
        }
        return this.disposal
      }
      async release() {
        this.lifetime.abort(new DictationRecordingError('cancelled'))
        if (this.limitTimer !== null) {
          this.unschedule(this.limitTimer)
          this.limitTimer = null
        }
        if (this.recorder?.state === 'recording') {
          try { this.recorder.stop() } catch { /* уже остановлен */ }
        }
        for (const track of this.stream?.getTracks?.() ?? []) { try { track.stop() } catch { /* уже */ } }
        this.stream = null
        const context = this.context
        this.context = null
        this.chunks = []
        try {
          if (context && context.state !== 'closed' && typeof context.close === 'function') await context.close()
        } catch { /* контекст уже закрыт */ }
      }
    }

    async function defaultDictationTranscribe({ audioBase64, signal }) {
      let response
      try {
        response = await fetch(DICTATION_TRANSCRIBE_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ audioBase64 }),
          signal,
        })
      } catch (error) {
        if (error?.name === 'AbortError') throw error
        throw new DictationRequestError('server', 'Не удалось связаться с сервером диктовки. Проверьте соединение и повторите.')
      }
      let body = null
      try { body = await response.json() } catch { /* ниже покажем ошибку */ }
      if (!response.ok) {
        const kind = body?.code === 'provider' ? 'provider' : body?.code === 'service' ? 'service' : 'server'
        const message = typeof body?.error === 'string' && body.error
          ? body.error : 'Не удалось распознать речь. Повторите попытку.'
        throw new DictationRequestError(kind, message)
      }
      if (!body || typeof body.text !== 'string') {
        throw new DictationRequestError('server', 'Не удалось распознать речь. Повторите попытку.')
      }
      return body
    }

    /**
     * Сессия диктовки без привязки к React: один активный захват, вставка только в поле,
     * для которого начата запись, и никакой автоматической отправки ответа.
     */
    class DictationSession {
      constructor(options = {}) {
        this.options = options
        this.onChange = typeof options.onChange === 'function' ? options.onChange : () => {}
        this.onResult = typeof options.onResult === 'function' ? options.onResult : () => {}
        this.transcribe = typeof options.transcribe === 'function'
          ? options.transcribe : defaultDictationTranscribe
        this.state = {
          phase: 'idle', fieldKey: null, selection: null, message: '',
          errorKind: null, startedAt: null,
        }
        this.runId = 0
        this.active = null
      }
      snapshot() { return { ...this.state } }
      emit(patch) {
        this.state = { ...this.state, ...patch }
        this.onChange(this.snapshot())
      }
      async fail(record, error) {
        if (this.active !== record) return
        this.runId += 1
        this.active = null
        record.controller.abort()
        try { await record.recorder?.dispose?.() } catch { /* ресурсы уже освобождены */ }
        const known = error instanceof DictationRecordingError || error instanceof DictationRequestError
        const kind = known ? error.kind : 'recording'
        const message = known && error.message ? error.message : dictationErrorMessage(kind)
        this.emit({
          phase: 'error', fieldKey: record.fieldKey, selection: record.selection,
          message, errorKind: kind, startedAt: null,
        })
      }
      async start(fieldKey, selection) {
        if (this.active) return false
        if (!dictationField(fieldKey)) return false
        const runId = ++this.runId
        const record = {
          runId, fieldKey, selection: normalizeDictationSelection(selection),
          controller: new AbortController(), recorder: null,
        }
        this.active = record
        this.emit({
          phase: 'requesting', fieldKey, selection: record.selection,
          message: 'Запрашиваю доступ к микрофону…', errorKind: null, startedAt: null,
        })
        const alive = () => this.runId === runId && this.active === record
        const onLimit = () => { if (alive() && this.state.phase === 'recording') void this.stop() }
        const onInterrupt = error => {
          if (!alive()) return
          void this.fail(record, error instanceof Error ? error : new DictationRecordingError('interrupted'))
        }
        const createRecorder = this.options.createRecorder
          ?? ((callbacks) => new DictationRecorder(callbacks))
        let recorder
        try {
          recorder = createRecorder({ onLimit, onInterrupt })
        } catch {
          await this.fail(record, new DictationRecordingError('unavailable'))
          return false
        }
        record.recorder = recorder
        try {
          await recorder.start()
        } catch (error) {
          if (!alive()) {
            try { await recorder.dispose?.() } catch { /* уже */ }
            return false
          }
          await this.fail(record, error)
          return false
        }
        if (!alive()) {
          try { await recorder.dispose?.() } catch { /* уже */ }
          return false
        }
        this.emit({
          phase: 'recording', fieldKey, selection: record.selection,
          message: 'Идёт запись…', startedAt: Date.now(),
        })
        return true
      }
      async stop() {
        const record = this.active
        if (!record || this.state.phase !== 'recording') return false
        if (this.runId !== record.runId) return false
        this.emit({ phase: 'processing', message: 'Обрабатываю запись…', startedAt: null })
        try {
          const bytes = await record.recorder.stop(this.options.maxDurationSeconds ?? DICTATION_LIMITS.maxDurationSeconds)
          if (this.runId !== record.runId || record.controller.signal.aborted) return false
          const problem = dictationAudioProblem(bytes)
          if (problem) throw new DictationRecordingError(problem)
          const audioBase64 = dictationBase64(bytes)
          this.emit({ phase: 'transcribing', message: 'Распознаю речь…' })
          const result = await this.transcribe({ audioBase64, signal: record.controller.signal })
          if (this.runId !== record.runId || record.controller.signal.aborted) return false
          const text = typeof result?.text === 'string' ? result.text : ''
          if (!text.trim()) throw new DictationRecordingError('no-speech')
          this.runId += 1
          this.active = null
          try { await record.recorder?.dispose?.() } catch { /* ресурсы уже освобождены */ }
          this.onResult({ fieldKey: record.fieldKey, selection: record.selection, text })
          this.emit({
            phase: 'success', fieldKey: record.fieldKey, selection: null,
            message: 'Текст вставлен. Проверьте и отредактируйте.', errorKind: null,
            startedAt: null,
          })
          return true
        } catch (error) {
          if (record.controller.signal.aborted || this.runId !== record.runId) return false
          if (error?.name === 'AbortError') return false
          await this.fail(record, error)
          return false
        }
      }
      async cancel() {
        const record = this.active
        if (!record) return false
        const transcribing = this.state.phase === 'transcribing'
        this.runId += 1
        this.active = null
        record.controller.abort()
        try { await record.recorder?.dispose?.() } catch { /* ресурсы уже освобождены */ }
        this.emit({
          phase: 'idle', fieldKey: record.fieldKey, selection: null,
          message: transcribing ? 'Распознавание отменено.' : 'Запись отменена.',
          errorKind: null, startedAt: null,
        })
        return true
      }
      dispose() {
        const record = this.active
        if (!record) return Promise.resolve()
        this.runId += 1
        this.active = null
        record.controller.abort()
        try { return Promise.resolve(record.recorder?.dispose?.()).catch(() => {}) } catch { return Promise.resolve() }
      }
    }

    const GRAPH_TAB_ID = 'dsh-learning/graph'
    const GRAPH_TAB_KIND = 'learning-graph'
    const GRAPH_ERROR_MESSAGES = {
      missing: 'Граф знаний ещё не создан. Он появится после сохранения урока.',
      'too-large': 'Файл графа слишком большой для просмотра.',
      unsafe: 'Файл графа содержит небезопасное содержимое и не открыт.',
      invalid: 'Файл графа повреждён или не является SVG.',
      session: 'Не удалось выбрать сессию для графа.',
      read: 'Не удалось прочитать файл графа.',
    }
    function graphLoadResult(status, body) {
      if (status >= 200 && status < 300 && body && typeof body.svg === 'string') {
        return { ok: true, svg: body.svg }
      }
      const known = typeof body?.code === 'string' ? GRAPH_ERROR_MESSAGES[body.code] : undefined
      return { ok: false, message: known || 'Не удалось загрузить граф.' }
    }
    function resetGraphView() {
      return { scale: 1, x: 0, y: 0 }
    }
    function clampGraphScale(scale) {
      return Math.max(0.25, Math.min(4, Number.isFinite(scale) ? scale : 1))
    }
    function panGraphView(view, dx, dy) {
      return { ...view, x: view.x + dx, y: view.y + dy }
    }
    function zoomGraphAt(view, factor, pointX, pointY) {
      const scale = clampGraphScale(view.scale * factor)
      if (scale === view.scale) return view
      const ratio = scale / view.scale
      return {
        scale,
        x: pointX - (pointX - view.x) * ratio,
        y: pointY - (pointY - view.y) * ratio,
      }
    }
    function graphViewTransform(view) {
      return `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
    }

    const titles = {
      learn_start: 'Урок', learn_probe: 'Диагностика', learn_plan: 'План урока', learn_predict: 'Прогноз',
      learn_check: 'Проверка понимания', learn_recap: 'Своими словами', learn_save: 'Сохранение в граф знаний', learn_graph: 'Граф знаний',
      learn_lessons: 'Уроки', learn_problem: 'Задача', learn_grade: 'Результат практики',
      learn_assess: 'Оценка ответа',
    }
    const line = (label, value, style) => value === undefined || value === null || value === ''
      ? null
      : h('div', { style: { whiteSpace: 'pre-wrap', ...style } }, h('span', { style: { opacity: 0.6 } }, `${label}: `), String(value))
    const item = (it, index) => h('div', { key: index, style: { marginTop: 8 } },
      h('div', { style: { whiteSpace: 'pre-wrap', fontWeight: 600 } }, it.question),
      line('Ваш ответ', it.answer),
      line('Уверенность', it.confidence === null || it.confidence === undefined ? null : `${it.confidence}%`),
      line('Итог', it.result, { color: it.result === 'верно' ? '#2e9e5b' : '#d9822b' }),
      it.result && it.result !== 'верно' ? line('Верный ответ', it.correct) : null,
      line('Разбор', it.explanation))
    // Пока ответа нет, показывается только название: аргументы вызова содержат правильный вариант.
    const row = (title) => (props) => {
      const view = props.phase === 'result' ? props.block.meta : undefined
      const failed = props.phase === 'result' && props.block.isError
      const head = h('div', { style: { opacity: 0.65 } }, `● ${title}${failed ? ' — не выполнено' : ''}${view?.status ? ` — ${view.status}` : ''}`)
      if (!view?.items) return h('div', { style: { fontSize: 13, padding: '2px 0' } }, head)
      return h('div', { style: { fontSize: 14, lineHeight: 1.5, padding: '6px 0' } },
        head, view.items.map(item), line('Ваши мысли', view.thinking, { marginTop: 4 }))
    }
    function LearningQuestionCardBody({ pending }) {
      const questions = pending.questions
      const form = learningQuestionForm(questions)
      const [values, setValues] = React.useState(() => readLearningDraft(pending.key, questions)
        ?? initialLearningDraft(questions) ?? {})
      const [sending, setSending] = React.useState(false)
      const [error, setError] = React.useState('')
      const finished = React.useRef(false)
      const [snapshot, setSnapshot] = React.useState(() => {
        try { return pending.getSnapshot() } catch { return null }
      })
      React.useEffect(() => {
        const sync = () => {
          try {
            const next = pending.getSnapshot()
            setSnapshot(next && typeof next === 'object' ? next : null)
          } catch { /* карточка остаётся управляемой штатным каналом */ }
        }
        sync()
        let unsubscribe
        try { unsubscribe = pending.subscribe(sync) } catch { return }
        return () => {
          try { unsubscribe?.() } catch { /* уже отписались */ }
        }
      }, [pending])
      React.useEffect(() => {
        if (finished.current || snapshot?.closed === true) return
        if (learningDraftHasInput(questions, values)) saveLearningDraft(pending.key, questions, values)
        else clearLearningDraft(pending.key)
      }, [pending.key, questions, values, snapshot?.closed])
      React.useEffect(() => {
        if (snapshot?.closed === true) {
          finished.current = true
          clearLearningDraft(pending.key)
        }
      }, [pending.key, snapshot?.closed])
      React.useEffect(() => () => {
        try {
          if (pending.getSnapshot()?.closed === true) clearLearningDraft(pending.key)
        } catch { /* без снимка не удаляем черновик */ }
      }, [pending])
      const dictationRef = React.useRef(null)
      const dictationApplyRef = React.useRef(() => {})
      const dictationFieldsRef = React.useRef(new Map())
      const dictationCaretRef = React.useRef(null)
      const dictationClosedRef = React.useRef(false)
      const dictationValuesRef = React.useRef({})
      const [dictation, setDictation] = React.useState({
        phase: 'idle', fieldKey: null, selection: null, message: '', errorKind: null, startedAt: null,
      })
      const [dictationStatus, setDictationStatus] = React.useState({ loading: true, data: null, error: '' })
      const [dictationReload, setDictationReload] = React.useState(0)
      const [dictationNow, setDictationNow] = React.useState(() => Date.now())
      const dictationEnv = dictationEnvironment()
      dictationClosedRef.current = finished.current || snapshot?.closed === true
      dictationValuesRef.current = values
      if (!dictationRef.current) {
        dictationRef.current = new DictationSession({
          onChange: next => {
            setDictation(next)
            if (next.phase === 'error' && ['provider', 'server', 'service'].includes(next.errorKind)) {
              setDictationReload(value => value + 1)
            }
          },
          onResult: payload => dictationApplyRef.current(payload),
        })
      }
      React.useEffect(() => {
        const abort = new AbortController()
        setDictationStatus(current => ({ ...current, loading: true, error: '' }))
        ;(async () => {
          try {
            const response = await fetch(DICTATION_STATUS_URL, { signal: abort.signal })
            let body = null
            try { body = await response.json() } catch { /* ниже покажем ошибку */ }
            if (abort.signal.aborted) return
            if (!response.ok || !body || typeof body !== 'object' || Array.isArray(body)) {
              setDictationStatus({ loading: false, data: null, error: 'Не удалось проверить доступность диктовки.' })
              return
            }
            setDictationStatus({ loading: false, data: body, error: '' })
          } catch {
            if (abort.signal.aborted) return
            setDictationStatus({ loading: false, data: null, error: 'Не удалось проверить доступность диктовки.' })
          }
        })()
        return () => abort.abort()
      }, [pending.key, dictationReload])
      React.useEffect(() => () => {
        try { void dictationRef.current?.dispose() } catch { /* уже освобождено */ }
      }, [])
      React.useEffect(() => {
        if (snapshot?.closed === true) {
          try { void dictationRef.current?.cancel() } catch { /* уже освобождено */ }
        }
      }, [snapshot?.closed])
      React.useEffect(() => {
        if (dictation.phase !== 'recording') return
        setDictationNow(Date.now())
        const timer = setInterval(() => setDictationNow(Date.now()), 500)
        return () => clearInterval(timer)
      }, [dictation.phase])
      React.useEffect(() => {
        const pendingCaret = dictationCaretRef.current
        if (!pendingCaret) return
        dictationCaretRef.current = null
        const field = dictationFieldsRef.current.get(pendingCaret.fieldKey)
        if (field && typeof field.setSelectionRange === 'function') {
          try { field.setSelectionRange(pendingCaret.start, pendingCaret.end) } catch { /* поле уже недоступно */ }
        }
      }, [values])
      if (!form) return null

      const ready = Boolean(snapshot) && snapshot.channel !== 'none' && snapshot.closed !== true
      const answer = buildLearningAnswer(questions, values)
      const canSubmit = Boolean(answer) && ready && !sending
      const dictationBusy = ['requesting', 'recording', 'processing', 'transcribing'].includes(dictation.phase)
      const dictationFieldRef = fieldKey => element => {
        if (element) dictationFieldsRef.current.set(fieldKey, element)
        else dictationFieldsRef.current.delete(fieldKey)
      }
      dictationApplyRef.current = payload => {
        if (finished.current || dictationClosedRef.current) return
        const field = dictationField(payload?.fieldKey)
        if (!field) return
        const valid = field.part === 'thoughts'
          ? Boolean(form.thoughts && form.thoughts.id === field.id)
          : form.items.some(item => item.answer.id === field.id)
        if (!valid || !dictationFieldsRef.current.has(payload.fieldKey)) return
        const applied = dictationApplyText(dictationValuesRef.current, payload.fieldKey, payload.selection, payload.text)
        if (!applied) return
        dictationCaretRef.current = { fieldKey: payload.fieldKey, start: applied.caret.start, end: applied.caret.end }
        setValues(applied.values)
      }
      const startDictation = fieldKey => {
        if (!ready || !dictationEnv.available || dictationBusy) return
        const statusData = dictationStatus.data
        if (!statusData?.ready) return
        const element = dictationFieldsRef.current.get(fieldKey)
        const selection = element && typeof element.selectionStart === 'number'
          ? { start: element.selectionStart,
            end: typeof element.selectionEnd === 'number' ? element.selectionEnd : element.selectionStart }
          : null
        setError('')
        const session = dictationRef.current
        if (!session) return
        void session.start(fieldKey, selection)
      }
      const stopDictation = () => { void dictationRef.current?.stop() }
      const cancelDictation = () => { void dictationRef.current?.cancel() }
      const dictationButtonStyle = {
        color: 'inherit', font: 'inherit', fontSize: 13, cursor: 'pointer', padding: '4px 9px',
        border: '1px solid #7776', borderRadius: 7, background: 'transparent',
      }
      const dictationControls = (fieldKey, label) => {
        const activeHere = dictationBusy && dictation.fieldKey === fieldKey
        const statusData = dictationStatus.data
        const canStart = ready && dictationEnv.available && statusData?.ready === true && !dictationBusy
        const disabledReason = dictationBusy && !activeHere ? 'Идёт запись в другом поле карточки.'
          : !dictationEnv.available ? dictationEnv.message
          : !ready ? 'Карточка ещё не готова.'
          : dictationStatus.loading ? 'Проверяю доступность диктовки…'
          : dictationStatus.error ? dictationStatus.error
          : statusData?.ready === true ? ''
          : (statusData?.message || 'Диктовка недоступна.')
        const controls = []
        if (activeHere && dictation.phase === 'recording') {
          controls.push(h('button', { type: 'button', onClick: stopDictation,
            'aria-label': 'Остановить запись: ' + label, style: dictationButtonStyle }, 'Остановить'))
        } else if (activeHere) {
          const text = dictation.phase === 'requesting' ? 'Запрос микрофона…'
            : dictation.phase === 'processing' ? 'Обрабатываю…' : 'Распознаю…'
          controls.push(h('button', { type: 'button', disabled: true,
            style: { ...dictationButtonStyle, opacity: 0.6, cursor: 'default' } }, text))
        } else {
          const retry = dictation.phase === 'error' && dictation.fieldKey === fieldKey
          controls.push(h('button', {
            type: 'button', disabled: !canStart, onClick: () => startDictation(fieldKey),
            title: canStart ? undefined : disabledReason,
            'aria-label': (retry ? 'Повторить диктовку: ' : 'Диктовать: ') + label,
            style: { ...dictationButtonStyle, opacity: canStart ? 1 : 0.55,
              cursor: canStart ? 'pointer' : 'not-allowed' },
          }, retry ? 'Повторить' : 'Диктовать'))
        }
        if (activeHere) {
          controls.push(h('button', { type: 'button', onClick: cancelDictation,
            'aria-label': 'Отменить диктовку: ' + label, style: dictationButtonStyle }, 'Отменить'))
        }
        let note = null
        if (activeHere) {
          const elapsed = dictation.startedAt ? dictationNow - dictation.startedAt : 0
          note = h('span', { role: 'status', style: { fontSize: 12, opacity: 0.85 } },
            dictation.phase === 'recording' ? `● Идёт запись ${formatDictationTime(elapsed)}`
              : dictation.phase === 'requesting' ? '● Запрашиваю микрофон…'
              : dictation.phase === 'processing' ? '● Обрабатываю запись…' : '● Распознаю речь…')
        } else if (dictation.phase === 'error' && dictation.fieldKey === fieldKey) {
          note = h('span', { role: 'alert', style: { fontSize: 12, color: '#d9822b' } }, dictation.message)
        } else if ((dictation.phase === 'idle' || dictation.phase === 'success')
          && dictation.fieldKey === fieldKey && dictation.message) {
          note = h('span', { role: 'status', style: { fontSize: 12, opacity: 0.75 } }, dictation.message)
        }
        return h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 } },
          ...controls, note)
      }
      const textareaStyle = {
        width: '100%', boxSizing: 'border-box', resize: 'vertical', minHeight: 44,
        color: 'inherit', background: 'transparent', border: '1px solid #7776',
        borderRadius: 7, padding: '7px 9px', font: 'inherit',
      }
      const update = (id, value) => {
        setError('')
        setValues(current => ({ ...current, [id]: value }))
      }
      const submit = async () => {
        if (!answer || !ready || sending) return
        // Отмена с обновлением состояния: если отправка ответа не удастся, диктовка не залипнет.
        try { void dictationRef.current?.cancel() } catch { /* уже освобождено */ }
        setSending(true)
        setError('')
        try {
          await pending.answer(answer)
          finished.current = true
          clearLearningDraft(pending.key)
        } catch (failure) {
          setError(failure?.message || 'Не удалось отправить ответ')
          setSending(false)
        }
      }
      const optionStyle = active => ({
        textAlign: 'left', color: 'inherit', cursor: 'pointer', padding: '7px 10px',
        border: `1px solid ${active ? '#5b9dd9' : '#7776'}`, borderRadius: 7,
        background: active ? '#5b9dd933' : 'transparent', font: 'inherit',
      })
      const choice = (id, options, value) => h('div', {
        key: id, role: 'group', 'aria-label': 'Варианты ответа', style: { display: 'grid', gap: 6 },
      }, ...options.map(option => {
        const active = value?.selected === option.label
        return h('button', {
          key: option.label, type: 'button', 'aria-pressed': active,
          onClick: () => update(id, { selected: option.label, custom: '' }),
          style: optionStyle(active),
        }, option.label)
      }))
      const items = form.items.map((item, index) => {
        const raw = values[item.answer.id]
        const openFieldKey = dictationFieldKey('open', item.answer.id)
        const customFieldKey = dictationFieldKey('custom', item.answer.id)
        const confidence = normalizeConfidence(values[item.confidence.id]) ?? 50
        const heading = [
          item.answer.header && h('div', { style: { fontSize: 12, opacity: 0.65 } }, item.answer.header),
          h('div', { style: { fontWeight: 600, whiteSpace: 'pre-wrap' } }, item.answer.question),
        ]
        const body = item.kind === 'open'
          ? [
              h('textarea', {
                ref: dictationFieldRef(openFieldKey),
                value: typeof raw === 'string' ? raw : '',
                'aria-label': 'Мои мысли: ' + item.answer.question, rows: 4, placeholder: 'Мои мысли',
                onChange: event => update(item.answer.id, event.target.value),
                style: { ...textareaStyle, minHeight: 96 },
              }),
              dictationControls(openFieldKey, 'поле «Мои мысли»: ' + item.answer.question),
              h('div', { style: { display: 'flex' } },
                h('button', {
                  type: 'button', 'aria-pressed': raw === DONT_KNOW,
                  onClick: () => update(item.answer.id, DONT_KNOW),
                  style: optionStyle(raw === DONT_KNOW),
                }, DONT_KNOW)),
            ]
          : [
              choice(item.answer.id, item.answer.options, raw && typeof raw === 'object'
                ? raw : { selected: null, custom: '' }),
              h('textarea', {
                ref: dictationFieldRef(customFieldKey),
                value: raw && typeof raw === 'object' ? raw.custom ?? '' : '',
                'aria-label': 'Свой ответ: ' + item.answer.question, rows: 2,
                placeholder: 'Свой ответ (заменит выбранный вариант)',
                onChange: event => update(item.answer.id, { selected: null, custom: event.target.value }),
                style: textareaStyle,
              }),
              dictationControls(customFieldKey, 'поле «Свой ответ»: ' + item.answer.question),
            ]
        return h('div', {
          key: item.answer.id,
          style: {
            display: 'grid', gap: 8, paddingTop: index ? 10 : 0,
            borderTop: index ? '1px solid #7773' : undefined,
          },
        },
        ...heading,
        ...body,
        h('label', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { whiteSpace: 'nowrap', fontSize: 13 } }, 'Уверенность'),
          h('input', {
            type: 'range', min: 0, max: 100, step: 1, value: confidence,
            'aria-label': 'Уверенность: ' + item.answer.question,
            onChange: event => update(item.confidence.id, Number(event.target.value)),
            style: { flex: 1 },
          }),
          h('span', { style: { width: 44, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, `${confidence}%`)))
      })
      const thoughtsFieldKey = form.thoughts ? dictationFieldKey('thoughts', form.thoughts.id) : null
      const dictationNoticeText = !dictationEnv.available ? dictationEnv.message
        : dictationStatus.loading ? 'Проверяю доступность диктовки…'
        : dictationStatus.error ? dictationStatus.error
        : dictationStatusNotice(dictationStatus.data)
      const dictationNotice = h('div', {
        role: 'status', 'aria-live': 'polite',
        style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12, opacity: 0.8 },
      },
      dictationNoticeText ? h('span', {}, dictationNoticeText) : null,
      h('button', { type: 'button', onClick: () => setDictationReload(n => n + 1),
        style: { ...dictationButtonStyle, fontSize: 12, padding: '2px 7px' } }, 'Проверить снова'))
      const thoughts = form.thoughts && h('div', {
        key: form.thoughts.id, style: { display: 'grid', gap: 6, paddingTop: 10, borderTop: '1px solid #7773' },
      },
      h('div', { style: { fontWeight: 600 } }, 'Мои мысли'),
      h('div', { style: { fontSize: 13, opacity: 0.75, whiteSpace: 'pre-wrap' } }, form.thoughts.question),
      h('textarea', {
        ref: dictationFieldRef(thoughtsFieldKey),
        value: typeof values[form.thoughts.id] === 'string' ? values[form.thoughts.id] : '',
        'aria-label': 'Мои мысли', rows: 3, placeholder: 'Сырые мысли, сомнения, догадки',
        onChange: event => update(form.thoughts.id, event.target.value), style: textareaStyle,
      }),
      dictationControls(thoughtsFieldKey, 'поле «Мои мысли»'))
      return h('div', {
        'data-question-key': pending.key,
        style: {
          display: 'grid', gap: 10, padding: 12, margin: '8px 0', border: '1px solid #7775',
          borderRadius: 9, maxHeight: '60vh', overflowY: 'auto', color: 'inherit', fontSize: 14,
        },
      },
      ...items,
      thoughts,
      dictationNotice,
      error ? h('div', { role: 'alert', style: { color: '#d9822b' } }, error) : null,
      !ready ? h('div', { role: 'status', style: { opacity: 0.7, fontSize: 13 } }, 'Ожидаю возможность ответить…') : null,
      h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
        h('button', {
          type: 'button', disabled: !canSubmit, onClick: submit,
          style: {
            color: 'inherit', font: 'inherit', cursor: canSubmit ? 'pointer' : 'not-allowed',
            opacity: canSubmit ? 1 : 0.5, border: '1px solid #7776', borderRadius: 7,
            padding: '7px 12px', background: '#5b9dd933',
          },
        }, sending ? 'Отправляю…' : 'Ответить')))
    }
    function LearningQuestionCard(props) {
      return h(LearningQuestionCardBody, { key: props.matched.key, pending: props.matched })
    }
    let liveUpdates = null
    function GraphTab({ sessionId }) {
      const [view, setView] = React.useState(resetGraphView)
      const [url, setUrl] = React.useState('')
      const [error, setError] = React.useState('')
      const [loading, setLoading] = React.useState(true)
      const [reload, setReload] = React.useState(0)
      const viewport = React.useRef(null)
      const drag = React.useRef(null)
      React.useEffect(() => {
        if (!liveUpdates) return
        return liveUpdates.subscribeSession(sessionId, () => setReload(n => n + 1))
      }, [sessionId])
      React.useEffect(() => {
        setView(resetGraphView())
      }, [sessionId])
      React.useEffect(() => {
        const abort = new AbortController()
        let objectUrl = ''
        setLoading(true)
        setError('')
        setUrl('')
        ;(async () => {
          if (!sessionId) {
            setError(GRAPH_ERROR_MESSAGES.session)
            setLoading(false)
            return
          }
          try {
            const response = await fetch('/plugins/dsh-learning/graph?session=' + encodeURIComponent(sessionId), {
              signal: abort.signal,
            })
            let body = null
            try { body = await response.json() } catch { /* ниже покажем ошибку */ }
            if (abort.signal.aborted) return
            const result = graphLoadResult(response.status, body)
            if (!result.ok) {
              setError(result.message)
              setLoading(false)
              return
            }
            if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
              setError('Просмотр SVG недоступен в этом окне.')
              setLoading(false)
              return
            }
            objectUrl = URL.createObjectURL(new Blob([result.svg], { type: 'image/svg+xml' }))
            if (abort.signal.aborted) {
              URL.revokeObjectURL(objectUrl)
              objectUrl = ''
              return
            }
            setUrl(objectUrl)
          } catch {
            if (abort.signal.aborted) return
            setError('Не удалось загрузить граф.')
            setLoading(false)
          }
        })()
        return () => {
          abort.abort()
          if (objectUrl) URL.revokeObjectURL(objectUrl)
        }
      }, [sessionId, reload])
      React.useEffect(() => {
        const el = viewport.current
        if (!el) return
        const onWheel = event => {
          if (!event.deltaY) return
          event.preventDefault()
          const rect = el.getBoundingClientRect()
          const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
          setView(current => zoomGraphAt(current, factor,
            event.clientX - rect.left, event.clientY - rect.top))
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => el.removeEventListener('wheel', onWheel)
      }, [])
      const zoom = factor => {
        const el = viewport.current
        setView(current => zoomGraphAt(current, factor, (el?.clientWidth ?? 0) / 2, (el?.clientHeight ?? 0) / 2))
      }
      const pointerDown = event => {
        if (event.button !== undefined && event.button !== 0) return
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
        try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* без захвата мыши */ }
      }
      const pointerMove = event => {
        const state = drag.current
        if (!state || state.pointerId !== event.pointerId) return
        const dx = event.clientX - state.x
        const dy = event.clientY - state.y
        state.x = event.clientX
        state.y = event.clientY
        setView(current => panGraphView(current, dx, dy))
      }
      const pointerEnd = event => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null
      }
      const graphButton = (label, title, action) => h('button', {
        type: 'button', title, 'aria-label': title, onClick: action,
        style: {
          color: 'inherit', font: 'inherit', cursor: 'pointer', border: '1px solid #7776',
          borderRadius: 7, padding: '6px 10px', background: 'transparent',
        },
      }, label)
      return h('div', {
        style: { height: '100%', display: 'flex', flexDirection: 'column', gap: 8, padding: 8, boxSizing: 'border-box', color: 'inherit' },
      },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
        graphButton('+', 'Увеличить граф', () => zoom(1.2)),
        graphButton('−', 'Уменьшить граф', () => zoom(1 / 1.2)),
        graphButton('Сброс', 'Сбросить масштаб и сдвиг', () => setView(resetGraphView())),
        h('span', { style: { marginLeft: 'auto', fontSize: 12, opacity: 0.7 } }, `${Math.round(view.scale * 100)}%`)),
      h('div', {
        ref: viewport,
        onPointerDown: pointerDown, onPointerMove: pointerMove,
        onPointerUp: pointerEnd, onPointerCancel: pointerEnd,
        style: {
          position: 'relative', flex: 1, minHeight: 120, overflow: 'hidden',
          border: '1px solid #7775', borderRadius: 9, cursor: 'grab', touchAction: 'none',
          background: '#ffffff0d',
        },
      },
      loading ? h('div', {
        style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', opacity: 0.7 },
      }, 'Загрузка графа…') : null,
      error ? h('div', { role: 'alert', style: { padding: 12, whiteSpace: 'pre-wrap' } }, error) : null,
      url && !error ? h('img', {
        src: url, alt: 'Граф знаний', draggable: false,
        onLoad: () => setLoading(false),
        onError: () => {
          setLoading(false)
          setError('Файл графа повреждён или недоступен.')
        },
        style: {
          display: 'block', maxWidth: 'none', transform: graphViewTransform(view),
          transformOrigin: '0 0', userSelect: 'none', pointerEvents: 'none',
        },
      }) : null))
    }
    const DASHBOARD_TABS = [
      { id: 'learning', label: 'Обучение' },
      { id: 'review', label: 'Повторение' },
      { id: 'graph', label: 'Граф знаний' },
      { id: 'progress', label: 'Прогресс' },
      { id: 'errors', label: 'Ошибки' },
      { id: 'history', label: 'История' },
    ]
    const DASHBOARD_PERIODS = [
      { value: '7', label: '7 дней' },
      { value: '30', label: '30 дней' },
      { value: '90', label: '90 дней' },
      { value: 'all', label: 'Всё время' },
    ]
    const DASHBOARD_STATE_KEY = 'dsh-learning:view:dashboard'
    const DASHBOARD_DEFAULT_TAB = 'learning'
    const DASHBOARD_DEFAULT_PERIOD = '30'
    const DASHBOARD_DAY_MS = 86400000
    const DASHBOARD_SUMMARY_CARDS = 4

    function pluralRu(count, one, few, many) {
      const mod10 = count % 10
      const mod100 = count % 100
      if (mod10 === 1 && mod100 !== 11) return one
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
      return many
    }
    function normalizeDashboardTab(value) {
      return DASHBOARD_TABS.some(tab => tab.id === value) ? value : DASHBOARD_DEFAULT_TAB
    }
    function normalizeDashboardPeriod(value) {
      const text = value === undefined || value === null || value === '' ? DASHBOARD_DEFAULT_PERIOD : String(value)
      return DASHBOARD_PERIODS.some(period => period.value === text) ? text : DASHBOARD_DEFAULT_PERIOD
    }
    function dashboardPeriodLabel(value) {
      const period = normalizeDashboardPeriod(value)
      return DASHBOARD_PERIODS.find(item => item.value === period).label
    }
    function dashboardScopeLabel(period) {
      const value = normalizeDashboardPeriod(period)
      return value === 'all' ? 'за всё время' : `за ${value} ${pluralRu(Number(value), 'день', 'дня', 'дней')}`
    }
    // Решение «нужно ли перезагружать данные» при смене урока/периода. Тот же выбор не меняет
    // зависимости эффекта загрузки: без changed=false экран застрял бы в «Загрузка…».
    function dashboardSelectionUpdate(state = {}, patch = {}) {
      const currentLessonId = typeof state?.lessonId === 'string' ? state.lessonId : ''
      const currentPeriod = normalizeDashboardPeriod(state?.period)
      const hasLesson = Boolean(patch && Object.prototype.hasOwnProperty.call(patch, 'lessonId'))
      const hasPeriod = Boolean(patch && Object.prototype.hasOwnProperty.call(patch, 'period'))
      const lessonId = hasLesson
        ? (typeof patch.lessonId === 'string' ? patch.lessonId : '')
        : currentLessonId
      const period = hasPeriod ? normalizeDashboardPeriod(patch.period) : currentPeriod
      return {
        changed: lessonId !== currentLessonId || period !== currentPeriod,
        lessonId, period,
      }
    }
    function resolveDashboardWorkspace(workspaces, preferredCwd) {
      const rows = (Array.isArray(workspaces) ? workspaces : []).filter(row => row && typeof row.cwd === 'string' && row.cwd)
      if (rows.length === 0) return null
      const wanted = workspacePathKey(preferredCwd)
      return (wanted && rows.find(row => workspacePathKey(row.cwd) === wanted)) || rows[0]
    }
    function resolveDashboardLesson(lessons, preferredLessonId, activeLessonId) {
      const rows = (Array.isArray(lessons) ? lessons : []).filter(row => row && typeof row.id === 'string')
      const find = id => (typeof id === 'string' && id ? rows.find(row => row.id === id) : null)
      return find(preferredLessonId) || find(activeLessonId) || rows[0] || null
    }
    function normalizeLessonPrefs(value) {
      const lessons = {}
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const [cwd, lessonId] of Object.entries(value)) {
          if (typeof cwd === 'string' && cwd && typeof lessonId === 'string' && lessonId) lessons[cwd] = lessonId
        }
      }
      return lessons
    }
    function readDashboardPrefs(storage = browserStorage()) {
      const empty = { cwd: '', lessons: {}, tab: DASHBOARD_DEFAULT_TAB, period: DASHBOARD_DEFAULT_PERIOD }
      if (!storage) return empty
      try {
        const raw = storage.getItem(DASHBOARD_STATE_KEY)
        if (!raw) return empty
        const saved = JSON.parse(raw)
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return empty
        return {
          cwd: typeof saved.cwd === 'string' ? saved.cwd : '',
          lessons: normalizeLessonPrefs(saved.lessons),
          tab: normalizeDashboardTab(saved.tab),
          period: normalizeDashboardPeriod(saved.period),
        }
      } catch {
        return empty
      }
    }
    function writeDashboardPrefs(prefs, storage = browserStorage()) {
      if (!storage) return false
      try {
        const source = prefs && typeof prefs === 'object' ? prefs : {}
        storage.setItem(DASHBOARD_STATE_KEY, JSON.stringify({
          cwd: typeof source.cwd === 'string' ? source.cwd : '',
          lessons: normalizeLessonPrefs(source.lessons),
          tab: normalizeDashboardTab(source.tab),
          period: normalizeDashboardPeriod(source.period),
        }))
        return true
      } catch {
        return false
      }
    }
    function formatDashboardDate(value, options = {}) {
      if (!value) return '—'
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      try {
        return new Intl.DateTimeFormat('ru-RU', {
          day: 'numeric',
          month: 'short',
          ...(options.year ? { year: 'numeric' } : {}),
          ...(options.time === false ? {} : { hour: '2-digit', minute: '2-digit' }),
        }).format(date)
      } catch {
        return date.toLocaleString()
      }
    }
    function formatDashboardPercent(rate) {
      return typeof rate === 'number' && Number.isFinite(rate) ? `${Math.round(rate * 100)}%` : '—'
    }
    // Зеркало проверок lib/reminders.js: клиентский бандл не может импортировать host-модуль.
    function browserReminderTimeZone() {
      try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      } catch {
        return 'UTC'
      }
    }
    function normalizeReminderTimeInput(value) {
      if (typeof value !== 'string') return null
      const trimmed = value.trim()
      return /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(trimmed) ? trimmed : null
    }
    function normalizeReminderTimeZoneInput(value) {
      if (typeof value !== 'string') return null
      const trimmed = value.trim()
      if (!trimmed || trimmed.length > 100) return null
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
        return trimmed
      } catch {
        return null
      }
    }
    function buildReminderRequest(action, { cwd, time, timeZone } = {}) {
      const body = { action, cwd: typeof cwd === 'string' ? cwd : '' }
      if (action === 'disable') return body
      if (action !== 'enable' && action !== 'update') return null
      const normalizedTime = normalizeReminderTimeInput(time)
      const normalizedZone = normalizeReminderTimeZoneInput(timeZone)
      if (!normalizedTime || !normalizedZone) return null
      return { ...body, time: normalizedTime, timeZone: normalizedZone }
    }
    function reminderStatusMeta(data) {
      const state = data && typeof data === 'object' ? data.state : ''
      if (state === 'active') return { kind: 'done', label: 'Включено' }
      if (state === 'orphaned') return { kind: 'review', label: 'Задача не найдена' }
      if (state === 'paused') return { kind: 'review', label: 'На паузе' }
      if (state === 'error') return { kind: 'error', label: 'Ошибка проверки' }
      if (state === 'unavailable') return { kind: 'idle', label: 'Недоступно' }
      if (state === 'disabled') return { kind: 'idle', label: 'Выключено' }
      return { kind: 'idle', label: 'Нет данных' }
    }
    function reminderTaskLines(task) {
      if (!task || typeof task !== 'object') return []
      const lines = []
      if (task.status === 'active' && task.scheduledAt) lines.push(`Следующее срабатывание: ${formatDashboardDate(task.scheduledAt, { year: true })}`)
      if (task.lastDelivery?.deliveredAt) {
        lines.push(`Последняя доставка: ${formatDashboardDate(task.lastDelivery.deliveredAt, { year: true })}`)
      }
      if (task.status === 'paused') lines.push('Задание на паузе — сохраните напоминание, чтобы возобновить его.')
      return lines
    }
    function planStepStatus(node) {
      if (node?.done) return { id: 'done', label: 'Пройдено', symbol: '✓', kind: 'done' }
      if ((node?.debt ?? 0) > 0 || node?.needsReexplain) {
        return { id: 'review', label: 'Требует повторения', symbol: '↻', kind: 'review' }
      }
      if (node?.predicted || (node?.askedCount ?? 0) > 0) {
        return { id: 'progress', label: 'В работе', symbol: '◐', kind: 'progress' }
      }
      return { id: 'idle', label: 'Не начато', symbol: '○', kind: 'idle' }
    }
    function planStepNextAction(node, { hasReviewIdeas = false } = {}) {
      if ((node?.debt ?? 0) > 0 || node?.needsReexplain) return 'Повторить ошибку: новое объяснение, затем проверка в чате.'
      if (node?.pending) return 'Ответ ожидает оценки.'
      if (!node?.predicted) return 'Сделать прогноз и изучить шаг в чате.'
      if (!node?.done) return 'Проверить понимание в чате; после ошибки — объяснение другим способом.'
      if (hasReviewIdeas) return 'Идея требует повторения — потренируйтесь в разделе «Повторение».'
      return 'Шаг пройден. Закрепите знание практикой.'
    }
    function dashboardSummary(data) {
      const summary = data && typeof data.summary === 'object' && data.summary ? data.summary : {}
      const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
      const period = normalizeDashboardPeriod(summary.period)
      const attempts = number(summary.attempts)
      const successRate = typeof summary.successRate === 'number' && Number.isFinite(summary.successRate)
        ? summary.successRate : null
      const lessonCount = Array.isArray(data?.lessons) ? data.lessons.length : 0
      return {
        hasLesson: Boolean(data?.lesson) || (summary.scope === 'all' && lessonCount > 0),
        scope: summary.scope === 'lesson' ? 'lesson' : 'all',
        period,
        scopeLabel: dashboardScopeLabel(period),
        nodesDone: number(summary.nodesDone),
        nodesTotal: number(summary.nodesTotal),
        progressPercent: typeof summary.progressPercent === 'number' && Number.isFinite(summary.progressPercent)
          ? summary.progressPercent : null,
        reviewCount: number(summary.reviewCount),
        propositionCount: number(summary.propositionCount),
        attempts,
        errors: number(summary.errors),
        successRate,
        hasPractice: attempts > 0,
      }
    }
    function nextDashboardAction(data) {
      const lesson = data?.lesson ?? null
      const overview = dashboardSummary(data)
      const allScope = !lesson && overview.scope === 'all' && overview.hasLesson
      const lessonList = allScope && Array.isArray(data.lessons)
        ? data.lessons.filter(item => item && typeof item === 'object')
        : []
      if (!lesson && !allScope) {
        return {
          label: 'Начните урок в чате с пресетом Learning: после диагностики здесь появятся шаги, повторения и прогресс.',
          button: 'К разделу «Обучение»', tab: 'learning',
        }
      }
      if (!allScope && !lesson.approved) {
        return {
          label: 'План урока ещё не согласован. Согласуйте его в чате с репетитором.',
          button: 'К разделу «Обучение»', tab: 'learning',
        }
      }
      if (allScope) {
        const unapproved = lessonList.find(item => !item.approved)
        if (unapproved) {
          return {
            label: `В уроке «${unapproved.topic || unapproved.id}» план ещё не согласован. Выберите его в шапке и согласуйте план в чате с репетитором.`,
            button: 'К разделу «Обучение»', tab: 'learning',
          }
        }
      }
      if (overview.reviewCount > 0) {
        // «Наступившие» = срок <= now, то есть статус review по D3. Ярлыки overdue/today
        // относятся только к очереди повторений и здесь не используются.
        const all = Array.isArray(data.propositions) ? data.propositions : []
        const due = all.filter(row => row?.status === 'review'
          && (overview.scope === 'all' || (Array.isArray(row.lessonIds) && row.lessonIds.includes(lesson.id))))
        const names = due.slice(0, 2).map(row => `«${row.text}»`).join(', ')
        return {
          label: `Повторить ${overview.reviewCount} ${pluralRu(overview.reviewCount, 'идею', 'идеи', 'идей')}${allScope ? ' по всем урокам' : ''}${names ? `: ${names}${due.length > 2 ? ' и ещё…' : ''}` : ''}`,
          button: 'К повторению', tab: 'review',
        }
      }
      if (allScope) {
        const inProgress = lessonList.find(item =>
          Number(item.nodesTotal) > 0 && Number(item.nodesDone) < Number(item.nodesTotal))
        if (inProgress) {
          const left = Number(inProgress.nodesTotal) - Number(inProgress.nodesDone)
          return {
            label: `В уроке «${inProgress.topic || inProgress.id}» осталось шагов: ${left}. Выберите его в шапке и продолжите обучение.`,
            button: 'К разделу «Обучение»', tab: 'learning',
          }
        }
        const unsaved = lessonList.find(item => !item.saved)
        if (unsaved) {
          return {
            label: `В уроке «${unsaved.topic || unsaved.id}» все шаги пройдены. Выберите его в шапке, объясните материал своими словами и сохраните урок в граф.`,
            button: 'К разделу «Обучение»', tab: 'learning',
          }
        }
        return {
          label: 'Всё повторено по всем урокам папки. Можно потренироваться по идеям из разных уроков.',
          button: 'Потренироваться', tab: 'review', practice: true, allLessons: true,
        }
      }
      const step = (Array.isArray(lesson.nodes) ? lesson.nodes : []).find(node => node && !node.done)
      if (step) {
        return {
          label: `Следующий шаг урока: «${step.title}».`,
          button: 'К уроку', tab: 'learning',
        }
      }
      if (!lesson.saved) {
        return {
          label: 'Все шаги пройдены. Осталось объяснить материал своими словами и сохранить урок в граф.',
          button: 'К уроку', tab: 'learning',
        }
      }
      return {
        label: 'Всё повторено. Можно потренироваться по уроку: репетитор подберёт новые задачи.',
        button: 'Потренироваться', tab: 'review', practice: true,
      }
    }
    const PRACTICE_SOURCE = 'learningPractice'
    const PRACTICE_TEXT_LIMIT = 200

    function practiceError(code, message) {
      return Object.assign(new Error(message), { code })
    }
    // Урок для запроса практики по идее: выбранный урок, иначе единственный урок идеи.
    function practiceLessonFor(data, lessons, lessonIds) {
      const current = data?.lesson
      if (current && typeof current.id === 'string' && current.id) {
        return { lessonId: current.id, lessonTopic: current.topic ?? '' }
      }
      const list = (Array.isArray(lessonIds) ? lessonIds : []).filter(id => typeof id === 'string' && id)
      if (list.length === 1) {
        const row = (Array.isArray(lessons) ? lessons : []).find(item => item?.id === list[0])
        return { lessonId: list[0], lessonTopic: row?.topic ?? '' }
      }
      return { lessonId: '', lessonTopic: '' }
    }
    function cleanPracticeValue(value, limit = PRACTICE_TEXT_LIMIT) {
      if (typeof value !== 'string') return ''
      return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit).trim()
    }
    function cleanPracticeId(value) {
      if (typeof value !== 'string') return ''
      // Сервер допускает id урока длиной до 128 символов, поэтому не режем раньше.
      const text = value.trim()
      return /^[A-Za-z0-9._:-]{1,128}$/.test(text) ? text : ''
    }
    // Текст для модели: только выбранная идея/урок и просьба потренироваться.
    // Ни ответа на текущий вопрос, ни команд для инструментов здесь нет.
    function buildPracticeRequest(input) {
      if (!input || typeof input !== 'object') return ''
      const lessonId = cleanPracticeId(input.lessonId)
      const propositionId = cleanPracticeId(input.propositionId)
      if (input.allLessons === true && !lessonId && !propositionId) {
        return 'Потренируй меня по идеям из всех уроков этой рабочей папки: подбери идеи для практики, задавай по одной новой задаче и проверяй мои ответы с помощью инструментов обучения. Решение заранее не показывай.'
      }
      if (!lessonId && !propositionId) return ''
      const lessonTopic = cleanPracticeValue(input.lessonTopic)
      const propositionText = cleanPracticeValue(input.propositionText)
      if (propositionId) {
        const idea = propositionText ? `${propositionId} «${propositionText}»` : propositionId
        const lesson = lessonId
          ? (lessonTopic ? ` (урок ${lessonId} «${lessonTopic}»)` : ` (урок ${lessonId})`)
          : ''
        return `Потренируй меня по выбранной идее: ${idea}${lesson}. Задай одну новую задачу на эту идею и проверь мой ответ с помощью инструментов обучения. Решение заранее не показывай.`
      }
      const lesson = lessonTopic ? `${lessonId} «${lessonTopic}»` : lessonId
      return `Потренируй меня по уроку: ${lesson}. Подбери идеи для практики, задавай по одной новой задаче и проверяй мои ответы с помощью инструментов обучения. Решение заранее не показывай.`
    }
    // Сервисы DSH регистрируются после apply плагина, поэтому читаем их в момент действия.
    function practiceCapability(appCtx) {
      const read = name => {
        try { return appCtx && typeof appCtx.get === 'function' ? appCtx.get(name) : undefined } catch { return undefined }
      }
      const sessions = read('sessions')
      const uiWorkspace = read('uiWorkspace')
      return {
        canSend: Boolean(sessions && typeof sessions.using === 'function'),
        canOpen: Boolean(uiWorkspace && typeof uiWorkspace.openSession === 'function'),
      }
    }
    /**
     * Отправка запроса в выбранную сессию через контракт DSH 0.4.0-rc.1, подтверждённый
     * живым probe в изолированной тестовой сессии: sessions.using(id, {source}) удерживает
     * сессию и открывает её scope; conversation.send(text) на AgentContext сессии ставит
     * сообщение в очередь хода. Root-context conversation.send не годится — он требует session scope.
     */
    async function sendPracticeRequest(appCtx, sessionId, text) {
      const request = typeof text === 'string' ? text.trim() : ''
      if (!request) throw practiceError('practiceRequest', 'Пустой запрос практики.')
      if (typeof sessionId !== 'string' || !sessionId) {
        throw practiceError('practiceSession', 'Нет открытой сессии для этой рабочей папки.')
      }
      if (!practiceCapability(appCtx).canSend) {
        throw practiceError('practiceUnavailable', 'Отправка сообщения со страницы недоступна в этой версии DSH.')
      }
      const sessions = appCtx.get('sessions')
      return await sessions.using(sessionId, { source: PRACTICE_SOURCE }, async reference => {
        const binding = reference?.binding
        const snapshot = binding?.session?.getSnapshot?.()
        if (snapshot && snapshot.openState !== 'open') {
          throw practiceError('practiceSession', 'Сессия не открыта или недоступна для отправки.')
        }
        const scoped = binding?.ctx
        const conversation = scoped && typeof scoped.get === 'function' ? scoped.get('conversation') : undefined
        if (!conversation || typeof conversation.send !== 'function') {
          throw practiceError('practiceUnavailable', 'Сервис отправки сообщений недоступен через сессию.')
        }
        await conversation.send(request)
        return true
      })
    }
    function openPracticeSession(appCtx, sessionId) {
      try {
        if (typeof sessionId !== 'string' || !sessionId) return false
        const uiWorkspace = appCtx && typeof appCtx.get === 'function' ? appCtx.get('uiWorkspace') : undefined
        if (!uiWorkspace || typeof uiWorkspace.openSession !== 'function') return false
        uiWorkspace.openSession(sessionId)
        return true
      } catch {
        return false
      }
    }
    async function copyPracticeText(text, navigatorLike = globalThis.navigator) {
      const value = typeof text === 'string' ? text : ''
      if (!value) return false
      try {
        if (!navigatorLike?.clipboard || typeof navigatorLike.clipboard.writeText !== 'function') return false
        await navigatorLike.clipboard.writeText(value)
        return true
      } catch {
        return false
      }
    }
    // Текст ошибки для пользователя: по-русски, без технических деталей DSH.
    function practiceFailureNotice(error) {
      const code = error && typeof error === 'object' ? error.code : undefined
      if (code === 'practiceUnavailable' || code === 'practiceSession') {
        const detail = cleanPracticeValue(error.message, 160) || 'сервис недоступен.'
        return `Отправка из страницы недоступна: ${detail} Скопируйте текст запроса ниже и вставьте его в поле сообщения сессии.`
      }
      return 'Не удалось отправить запрос в сессию. Проверьте, что сессия открыта, и попробуйте ещё раз. Скопируйте текст запроса ниже и вставьте его в поле сообщения сессии.'
    }
    const HISTORY_RESULT_META = {
      success: { kind: 'done', symbol: '✓', label: 'Успех' },
      error: { kind: 'error', symbol: '✕', label: 'Ошибка' },
      waiting: { kind: 'progress', symbol: '◐', label: 'Ожидает оценки' },
      unfinished: { kind: 'idle', symbol: '○', label: 'Не завершено' },
    }
    const HISTORY_RESULTS = [
      { value: 'all', label: 'Любой результат' },
      ...Object.entries(HISTORY_RESULT_META).map(([value, meta]) => ({ value, label: `${meta.symbol} ${meta.label}` })),
    ]

    const KNOWLEDGE_STATUSES = {
      learned: { kind: 'done', symbol: '✓', label: 'Изучено', next: 'Поддерживайте навык плановой практикой.' },
      review: { kind: 'review', symbol: '↻', label: 'Требует повторения', next: 'Повторите идею: срок наступил или последняя попытка была ошибкой.' },
      unchecked: { kind: 'idle', symbol: '○', label: 'Ещё не проверено', next: 'Пройдите практику по идее — статус обновится по результату.' },
    }
    function normalizeKnowledgeStatus(value) {
      return Object.prototype.hasOwnProperty.call(KNOWLEDGE_STATUSES, value) ? value : 'unchecked'
    }
    function knowledgeBadge(status) {
      const meta = KNOWLEDGE_STATUSES[normalizeKnowledgeStatus(status)]
      return { kind: meta.kind, symbol: meta.symbol, label: meta.label }
    }
    function formatDashboardConfidence(value) {
      return typeof value === 'number' && Number.isFinite(value) ? `${value}%` : 'не указана'
    }
    function dashboardNow(value) {
      const time = value instanceof Date ? value.getTime()
        : (typeof value === 'number' ? value : Date.parse(value))
      return Number.isFinite(time) ? new Date(time) : new Date()
    }
    function dashboardTimeOf(value) {
      if (typeof value === 'number') return Number.isFinite(value) ? value : null
      const time = Date.parse(value)
      return Number.isFinite(time) ? time : null
    }
    // Локальные границы суток браузера (D3): серверные группы по TZ Host для показа не годятся.
    function dashboardLocalDayRange(now) {
      const base = dashboardNow(now)
      const start = new Date(base)
      start.setHours(0, 0, 0, 0)
      const end = new Date(start)
      end.setDate(end.getDate() + 1)
      return { start, end }
    }
    function dashboardInPeriod(at, period, now) {
      const value = normalizeDashboardPeriod(period)
      if (value === 'all') return true
      const time = dashboardTimeOf(at)
      if (time === null) return false
      const end = dashboardNow(now).getTime()
      return time >= end - Number(value) * DASHBOARD_DAY_MS && time <= end
    }
    function isPseudoAllLesson(lessons, lessonId) {
      if (lessonId !== 'all') return false
      const rows = (Array.isArray(lessons) ? lessons : []).filter(row => row && typeof row.id === 'string')
      return rows.length > 0 && !rows.some(row => row.id === 'all')
    }
    // Охват «все уроки» — только null/undefined (как в аналитике T05). Строка 'all'
    // здесь обычный id урока: реальный урок all не затеняется псевдо-охватом.
    function propositionsInScope(propositions, lessonId) {
      const rows = Array.isArray(propositions) ? propositions : []
      if (lessonId === null || lessonId === undefined) return rows
      return rows.filter(row => Array.isArray(row?.lessonIds) && row.lessonIds.includes(lessonId))
    }
    function dashboardReviewGroups(propositions, { lessonId = null, now = new Date() } = {}) {
      const { start, end } = dashboardLocalDayRange(now)
      const groups = { overdue: [], today: [], upcoming: [], unscheduled: [], unchecked: [] }
      for (const row of propositionsInScope(propositions, lessonId)) {
        if (!row || typeof row !== 'object') continue
        if (row.status === 'unchecked') { groups.unchecked.push(row); continue }
        const due = dashboardTimeOf(row.review?.due)
        if (due === null) groups.unscheduled.push(row)
        else if (due < start.getTime()) groups.overdue.push(row)
        else if (due < end.getTime()) groups.today.push(row)
        else groups.upcoming.push(row)
      }
      const byDue = (a, b) => {
        const x = dashboardTimeOf(a?.review?.due)
        const y = dashboardTimeOf(b?.review?.due)
        if (x === null && y === null) return String(a?.id).localeCompare(String(b?.id))
        if (x === null) return 1
        if (y === null) return -1
        return x - y
      }
      for (const key of ['overdue', 'today', 'upcoming']) groups[key].sort(byDue)
      for (const key of ['unscheduled', 'unchecked']) {
        groups[key].sort((a, b) => String(a?.id).localeCompare(String(b?.id)))
      }
      return groups
    }
    // Причина только из доступных данных: последняя практика, подсказка, уверенность, срок.
    function reviewReason(row, now = new Date()) {
      if (!row || typeof row !== 'object') return 'Данных об идее нет.'
      const last = row.lastPractice && typeof row.lastPractice === 'object' ? row.lastPractice : null
      if (!last) return 'Практики по этой идее ещё не было: срок повторения не назначен.'
      const at = formatDashboardDate(last.at)
      const due = dashboardTimeOf(row.review?.due)
      const parts = []
      if (last.solved === false) {
        parts.push(`Последняя практика с ошибкой${at !== '—' ? ` (${at})` : ''}${last.hints > 0 ? ' и подсказкой' : ''}.`)
      } else if (last.hints > 0) {
        parts.push(`В последней практике была подсказка${at !== '—' ? ` (${at})` : ''}.`)
      }
      const confidence = typeof last.confidence === 'number' && Number.isFinite(last.confidence)
        ? last.confidence : null
      if (confidence !== null && confidence < 50) parts.push(`Низкая уверенность в последнем ответе: ${confidence}%.`)
      if (due === null) parts.push('Срок повторения не назначен.')
      else if (due > dashboardNow(now).getTime()) {
        parts.push(`Плановое повторение: ${formatDashboardDate(row.review?.due, { year: true })}.`)
      } else {
        parts.push(`Срок повторения наступил: ${formatDashboardDate(row.review?.due, { year: true })}.`)
      }
      return parts.join(' ')
    }
    /** Уроки попытки: явное lesson важнее; старые записи — только если targets→sources однозначны. */
    function dashboardLessonIdsForPractice(entry, sources) {
      if (typeof entry?.lesson === 'string' && entry.lesson) return [entry.lesson]
      const targets = Array.isArray(entry?.targets) ? entry.targets : []
      if (targets.length === 0) return []
      const rows = Array.isArray(sources) ? sources : []
      const ids = new Set()
      for (const target of targets) {
        let found = false
        for (const source of rows) {
          if (source?.proposition === target && typeof source.lesson === 'string' && source.lesson) {
            ids.add(source.lesson)
            found = true
          }
        }
        if (!found) return []
      }
      return ids.size === 1 ? [...ids] : []
    }
    /**
     * История для раздела «История»: практики и незавершённые попытки, локальный период,
     * фильтры урока (id; null — все уроки) и результата (success/error/waiting/unfinished).
     * Логика повторяет T05 historyRows, но считается на клиенте для независимых фильтров.
     */
    function dashboardHistoryRows(data, {
      lessonId = null, period = '30', result = 'all', now = new Date(),
    } = {}) {
      const practiceRows = Array.isArray(data?.practice) ? data.practice : []
      const attempts = Array.isArray(data?.attempts) ? data.attempts : []
      const propText = new Map((Array.isArray(data?.propositions) ? data.propositions : [])
        .map(row => [row?.id, row?.text]))
      const scopeAll = lessonId === null || lessonId === undefined
      const inScope = ids => scopeAll || (Array.isArray(ids) && ids.includes(lessonId))
      const since = (entry, fallback) => {
        const rows = Array.isArray(entry?.lessonIds) ? entry.lessonIds : fallback
        return Array.isArray(rows) ? rows : []
      }
      const graded = new Set()
      const rows = []
      for (const entry of practiceRows) {
        if (!entry || typeof entry !== 'object') continue
        if (typeof entry.attempt === 'string' && entry.attempt) graded.add(entry.attempt)
        if (!dashboardInPeriod(entry.at, period, now)) continue
        const lessonIds = since(entry, dashboardLessonIdsForPractice(entry, data?.sources))
        if (!inScope(lessonIds)) continue
        const targets = Array.isArray(entry.targets) ? entry.targets : []
        rows.push({
          kind: 'practice', at: entry.at ?? null, attempt: entry.attempt ?? null, problem: entry.problem ?? null,
          result: entry.solved === true ? 'success' : 'error',
          confidence: entry.confidence ?? null, hints: entry.hints ?? null,
          targets, lessonIds,
          ideas: targets.map(id => ({ id, text: propText.get(id) ?? null })),
        })
      }
      const info = new Map()
      for (const row of attempts) {
        if (!row || typeof row !== 'object' || typeof row.attempt !== 'string' || !row.attempt) continue
        const current = info.get(row.attempt) ?? { problem: null, hints: 0, answered: false, at: null, lesson: undefined }
        if (typeof row.problem === 'string' && row.problem && current.problem === null) current.problem = row.problem
        if (row.hint) current.hints += 1
        if (row.answered === true) current.answered = true
        const time = dashboardTimeOf(row.at)
        const currentTime = dashboardTimeOf(current.at)
        if (current.at === null || (time !== null && (currentTime === null || time > currentTime))) {
          current.at = row.at ?? null
        }
        if (current.lesson === undefined && typeof row.lesson === 'string') current.lesson = row.lesson
        info.set(row.attempt, current)
      }
      for (const [attempt, entry] of info) {
        if (graded.has(attempt)) continue
        if (entry.answered === false && !entry.problem) continue
        if (!dashboardInPeriod(entry.at, period, now)) continue
        const lessonIds = dashboardLessonIdsForPractice({ lesson: entry.lesson }, data?.sources)
        if (!inScope(lessonIds)) continue
        rows.push({
          kind: 'attempt', at: entry.at, attempt, problem: entry.problem,
          result: entry.answered ? 'waiting' : 'unfinished',
          confidence: null, hints: entry.hints, targets: [], ideas: [], lessonIds,
        })
      }
      const wanted = typeof result === 'string' && result ? result : 'all'
      const filtered = wanted === 'all' ? rows : rows.filter(row => row.result === wanted)
      return filtered.sort((a, b) => {
        const x = dashboardTimeOf(a.at)
        const y = dashboardTimeOf(b.at)
        if (x === null && y === null) return 0
        if (x === null) return 1
        if (y === null) return -1
        return y - x
      })
    }
    function planDebtNodes(lesson) {
      const nodes = Array.isArray(lesson?.nodes) ? lesson.nodes : []
      return nodes.filter(node => node && ((node.debt ?? 0) > 0 || node.needsReexplain))
    }

    // ---------- O1: графики прогресса ----------
    // Охват графика: null/undefined — «все уроки» (как в аналитике T05). Псевдо-значение
    // 'all' становится null, только если в папке нет реального урока с таким id.
    function progressScopeLessonId(data, lessonId) {
      if (lessonId === null || lessonId === undefined || lessonId === '') return null
      if (lessonId === 'all' && isPseudoAllLesson(data?.lessons, 'all')) return null
      return typeof lessonId === 'string' ? lessonId : null
    }
    function progressDayKey(time) {
      const date = new Date(time)
      if (Number.isNaN(date.getTime())) return null
      const pad = value => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }
    function progressDayFromKey(key) {
      const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key ?? ''))
      if (!match) return null
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
      return Number.isNaN(date.getTime()) ? null : date
    }
    /**
     * Оценённые практики выбранного охвата и периода (локальный период браузера).
     * Новые записи несут lessonIds/lesson; старые определяются через targets→sources,
     * неоднозначные относятся только к охвату «все уроки» (lessonId = null).
     * `confidence: null` не влияет на попытки и долю успешных.
     */
    function progressPracticeRows(data, { lessonId = null, period = '30', now = new Date() } = {}) {
      const scope = progressScopeLessonId(data, lessonId)
      const rows = []
      for (const entry of Array.isArray(data?.practice) ? data.practice : []) {
        if (!entry || typeof entry !== 'object') continue
        if (dashboardTimeOf(entry.at) === null) continue
        if (!dashboardInPeriod(entry.at, period, now)) continue
        const lessonIds = Array.isArray(entry.lessonIds)
          ? entry.lessonIds.filter(id => typeof id === 'string')
          : dashboardLessonIdsForPractice(entry, data?.sources)
        if (scope !== null && !lessonIds.includes(scope)) continue
        rows.push({ ...entry, lessonIds })
      }
      return rows
    }
    /**
     * Ряд по дням: только дни с реальными записями — отсутствующие дни не превращаются
     * в нули. `from` — начало выбранного периода (для `all` — первая реальная запись),
     * `to` — now. Для `all` подпись дня содержит год, чтобы не путать годы.
     */
    function progressDaySeries(rows, { period = '30', now = new Date() } = {}) {
      const value = normalizeDashboardPeriod(period)
      const base = dashboardNow(now)
      const byDay = new Map()
      let earliest = null
      for (const entry of Array.isArray(rows) ? rows : []) {
        if (!entry || typeof entry !== 'object') continue
        const time = dashboardTimeOf(entry.at)
        if (time === null) continue
        if (!dashboardInPeriod(entry.at, value, base)) continue
        const key = progressDayKey(time)
        const dayStart = key ? progressDayFromKey(key) : null
        if (!key || !dayStart) continue
        const day = byDay.get(key) ?? {
          key, date: dayStart.toISOString(),
          label: formatDashboardDate(dayStart, { time: false, year: value === 'all' }),
          attempts: 0, successes: 0, errors: 0,
        }
        day.attempts++
        if (entry.solved === true) day.successes++
        else if (entry.solved === false) day.errors++
        byDay.set(key, day)
        if (earliest === null || time < earliest) earliest = time
      }
      const days = [...byDay.values()]
        .sort((a, b) => a.key.localeCompare(b.key))
        .map(day => ({ ...day, rate: day.attempts > 0 ? day.successes / day.attempts : null }))
      if (days.length === 0) return { period: value, from: null, to: base.toISOString(), days: [] }
      const from = value === 'all' ? earliest : base.getTime() - Number(value) * DASHBOARD_DAY_MS
      return { period: value, from: new Date(from).toISOString(), to: base.toISOString(), days }
    }
    /** Текущее распределение статусов: не зависит от периода и не смешивается с историей. */
    function progressStatusSeries(data, { lessonId = null } = {}) {
      const scope = progressScopeLessonId(data, lessonId)
      const ids = Object.keys(KNOWLEDGE_STATUSES)
      const counts = Object.fromEntries(ids.map(id => [id, 0]))
      for (const row of propositionsInScope(Array.isArray(data?.propositions) ? data.propositions : [], scope)) {
        if (!row || typeof row !== 'object') continue
        counts[normalizeKnowledgeStatus(row.status)]++
      }
      const total = ids.reduce((sum, id) => sum + counts[id], 0)
      return {
        total,
        rows: ids.map(id => {
          const meta = KNOWLEDGE_STATUSES[id]
          return {
            id, kind: meta.kind, symbol: meta.symbol, label: meta.label,
            count: counts[id], share: total > 0 ? counts[id] / total : null,
          }
        }),
      }
    }
    /**
     * Очередь повторений по срокам (локальные сутки браузера, как в прототипе O1).
     * «Просрочено/Сегодня» берутся из тех же групп, что и раздел «Повторение»;
     * «предстоящие» делятся по числу дней от конца текущих суток. Непроверенные
     * и идеи без срока — отдельные счётчики, в сроки они не входят.
     */
    function progressQueueSeries(data, { lessonId = null, now = new Date() } = {}) {
      const scope = progressScopeLessonId(data, lessonId)
      const props = propositionsInScope(Array.isArray(data?.propositions) ? data.propositions : [], scope)
      const groups = dashboardReviewGroups(props, { lessonId: null, now })
      const { end } = dashboardLocalDayRange(now)
      const defs = [
        { id: 'overdue', label: 'Просрочено', kind: 'review' },
        { id: 'today', label: 'Сегодня', kind: 'review' },
        { id: 'next3', label: '1–3 дня', kind: 'learned' },
        { id: 'next7', label: '4–7 дней', kind: 'learned' },
        { id: 'next30', label: '8–30 дней', kind: 'learned' },
        { id: 'later', label: 'Более 30 дней', kind: 'learned' },
      ]
      const map = new Map(defs.map(def => [def.id, { ...def, count: 0, ideas: [] }]))
      const add = (id, row) => {
        const bucket = map.get(id)
        if (!bucket) return
        bucket.count++
        bucket.ideas.push({ id: row.id, text: row.text ?? null, due: row.review?.due ?? null })
      }
      for (const row of groups.overdue) add('overdue', row)
      for (const row of groups.today) add('today', row)
      for (const row of groups.upcoming) {
        const due = dashboardTimeOf(row?.review?.due)
        if (due === null) continue
        const days = (due - end.getTime()) / DASHBOARD_DAY_MS
        add(days <= 3 ? 'next3' : days <= 7 ? 'next7' : days <= 30 ? 'next30' : 'later', row)
      }
      const buckets = defs.map(def => map.get(def.id))
      const scheduledTotal = groups.overdue.length + groups.today.length + groups.upcoming.length
      return {
        buckets, scheduledTotal,
        maxCount: Math.max(1, ...buckets.map(bucket => bucket.count)),
        counts: {
          overdue: groups.overdue.length, today: groups.today.length, upcoming: groups.upcoming.length,
          unchecked: groups.unchecked.length, unscheduled: groups.unscheduled.length,
        },
        empty: scheduledTotal === 0,
      }
    }
    /** Причина пустой очереди: нет идей / нет проверок / сроки не назначены. */
    function progressQueueEmptyText(statuses, queue) {
      if (!statuses || statuses.total === 0) {
        return 'Идей в графе ещё нет — очередь повторений появится после сохранения урока.'
      }
      if (queue?.counts && queue.counts.unchecked === statuses.total) {
        return 'Проверенных идей пока нет — очередь повторений появится после первой практики.'
      }
      return 'Проверенные идеи есть, но срок повторения не назначен — очередь по срокам пуста. '
        + 'Сроки появятся после практики с назначенным сроком.'
    }
    /** Подписи выбранной точки/интервала: дата, фактические значения и сроки идей. */
    function progressDayCaption(series, key) {
      if (!key) return null
      const day = (Array.isArray(series?.days) ? series.days : []).find(item => item?.key === key)
      if (!day) return { found: false, key, text: 'Выбранная дата вне периода.' }
      return {
        found: true, key: day.key, label: day.label, attempts: day.attempts, successes: day.successes,
        errors: day.errors, rate: day.rate,
        text: `${day.label} · попыток: ${day.attempts} · успешно: ${day.successes} · ошибок: ${day.errors} `
          + `· доля успешных: ${formatDashboardPercent(day.rate)}`,
      }
    }
    function progressQueueCaption(queue, id) {
      if (!id) return null
      const bucket = (Array.isArray(queue?.buckets) ? queue.buckets : []).find(item => item?.id === id)
      if (!bucket) return { found: false, id, text: 'Интервал не найден.' }
      if (bucket.count === 0) return { found: true, id, count: 0, text: `${bucket.label}: идей нет.` }
      const ideas = Array.isArray(bucket.ideas) ? bucket.ideas : []
      const shown = ideas.slice(0, 3).map(idea => {
        const due = dashboardTimeOf(idea.due)
        const date = due === null ? 'срок не назначен' : `срок ${formatDashboardDate(idea.due, { year: true })}`
        return `«${idea.text || idea.id}» (${date})`
      }).join(', ')
      const more = ideas.length > 3 ? ' и ещё…' : ''
      return {
        found: true, id, count: bucket.count,
        text: `${bucket.label} · ${bucket.count} ${pluralRu(bucket.count, 'идея', 'идеи', 'идей')}: ${shown}${more}`,
      }
    }
    /** Линия доли успешных рвётся, если между днями с практикой есть пропуск. */
    function progressRateSegments(days) {
      const rows = (Array.isArray(days) ? days : []).filter(day => day && typeof day.key === 'string')
      const segments = []
      let current = []
      let previousKey = null
      for (const day of rows) {
        if (previousKey !== null) {
          const previous = progressDayFromKey(previousKey)
          if (previous) previous.setDate(previous.getDate() + 1)
          const expected = previous ? progressDayKey(previous.getTime()) : null
          if (expected !== day.key) {
            segments.push(current)
            current = []
          }
        }
        current.push(day)
        previousKey = day.key
      }
      if (current.length > 0) segments.push(current)
      return segments
    }

    const GRAPH_LARGE_NODE_LIMIT = 300
    const GRAPH_NODE_WIDTH = 240
    const GRAPH_NODE_GAP_X = 44
    const GRAPH_NODE_GAP_Y = 62
    const GRAPH_COMPONENT_GAP = 56
    const GRAPH_MAX_CONTENT_WIDTH = 1240
    const GRAPH_LINE_HEIGHT = 18
    const GRAPH_WRAP_WIDTH = 29
    const GRAPH_VIEW_PADDING = 12
    // Граф считается большим при числе узлов строго больше порога (ориентир спецификации — 300+).
    function graphViewportFit(rect, layout) {
      const width = Number(rect?.width) || 0
      const height = Number(rect?.height) || 0
      const vbW = Math.max(1, (Number(layout?.width) || 0) + GRAPH_VIEW_PADDING * 2)
      const vbH = Math.max(1, (Number(layout?.height) || 0) + GRAPH_VIEW_PADDING * 2)
      if (width <= 0 || height <= 0) return { scale: 1, vbW, vbH, offsetX: 0, offsetY: 0 }
      const scale = Math.min(width / vbW, height / vbH) || 1
      return {
        scale, vbW, vbH,
        offsetX: (width - vbW * scale) / 2,
        offsetY: (height - vbH * scale) / 2,
      }
    }

    function normalizeGraphQuery(value) {
      return String(value ?? '').trim().toLowerCase().replace(/ё/g, 'е')
    }
    function wrapGraphText(text, width = GRAPH_WRAP_WIDTH) {
      const source = String(text ?? '').replace(/\s+/g, ' ').trim()
      const words = source ? source.split(' ') : ['']
      const chunks = []
      for (const word of words) {
        if (word.length <= width) { chunks.push(word); continue }
        for (let i = 0; i < word.length; i += width) chunks.push(word.slice(i, i + width))
      }
      const lines = ['']
      for (const word of chunks) {
        const line = lines[lines.length - 1]
        if (line === '') lines[lines.length - 1] = word
        else if ((line + ' ' + word).length <= width) lines[lines.length - 1] = line + ' ' + word
        else lines.push(word)
      }
      return lines.length ? lines : ['']
    }
    /**
     * Раскладка графа: слабые компоненты; внутри — уровни по longest path направленных
     * рёбер после удаления обратных рёбер DFS; компоненты упаковываются в ограниченную
     * ширину. Возвращает предупреждения: отсутствующие узлы и обратные рёбра (циклы).
     */
    function buildGraphLayout(propositions, chains) {
      const seenIds = new Set()
      const nodes = (Array.isArray(propositions) ? propositions : [])
        .filter(prop => {
          if (!prop || typeof prop.id !== 'string' || !prop.id) return false
          if (seenIds.has(prop.id)) return false
          seenIds.add(prop.id)
          return true
        })
        .map(prop => {
          const lines = wrapGraphText(prop.text || prop.id)
          return { ...prop, w: GRAPH_NODE_WIDTH, lines, h: 42 + lines.length * GRAPH_LINE_HEIGHT + 8 }
        })
      const byId = new Map(nodes.map(node => [node.id, node]))
      const rawEdges = []
      const missing = []
      let missingCount = 0
      for (const chain of Array.isArray(chains) ? chains : []) {
        if (!chain || typeof chain !== 'object') continue
        const premises = Array.isArray(chain.premises) ? chain.premises : []
        for (const premise of premises) {
          if (typeof premise !== 'string' || !premise) continue
          const conclusion = typeof chain.conclusion === 'string' ? chain.conclusion : ''
          if (!byId.has(premise) || !byId.has(conclusion)) {
            missingCount++
            if (missing.length < 20) missing.push(`${premise}→${conclusion || '?'}`)
            continue
          }
          rawEdges.push({ from: premise, to: conclusion })
        }
      }
      const edgeKeys = new Set()
      const edges = rawEdges.filter(edge => {
        const key = `${edge.from}>${edge.to}`
        if (edgeKeys.has(key)) return false
        edgeKeys.add(key)
        return true
      })
      const undirected = new Map(nodes.map(node => [node.id, new Set()]))
      for (const edge of edges) {
        undirected.get(edge.from).add(edge.to)
        undirected.get(edge.to).add(edge.from)
      }
      const seen = new Set()
      const components = []
      for (const node of nodes) {
        if (seen.has(node.id)) continue
        const comp = []
        const queue = [node.id]
        seen.add(node.id)
        for (let head = 0; head < queue.length; head++) {
          const id = queue[head]
          comp.push(id)
          for (const next of undirected.get(id) ?? []) {
            if (!seen.has(next)) { seen.add(next); queue.push(next) }
          }
        }
        components.push(comp)
      }
      const outgoing = new Map(nodes.map(node => [node.id, []]))
      for (const edge of edges) outgoing.get(edge.from).push(edge.to)
      const color = new Map()
      const back = new Set()
      // Итеративный DFS: глубина стека не зависит от размера графа.
      for (const node of nodes) {
        if (color.get(node.id)) continue
        const stack = [{ id: node.id, index: 0 }]
        color.set(node.id, 1)
        while (stack.length > 0) {
          const frame = stack[stack.length - 1]
          const targets = outgoing.get(frame.id) ?? []
          if (frame.index >= targets.length) {
            color.set(frame.id, 2)
            stack.pop()
            continue
          }
          const to = targets[frame.index++]
          if (color.get(to) === 1) back.add(`${frame.id}>${to}`)
          else if (!color.get(to)) {
            color.set(to, 1)
            stack.push({ id: to, index: 0 })
          }
        }
      }
      const backEdges = edges.filter(edge => back.has(`${edge.from}>${edge.to}`))
      const forward = edges.filter(edge => !back.has(`${edge.from}>${edge.to}`))
      const level = new Map(nodes.map(node => [node.id, 0]))
      for (let pass = 0; pass < nodes.length; pass++) {
        let changed = false
        for (const edge of forward) {
          const next = (level.get(edge.from) ?? 0) + 1
          if (next > (level.get(edge.to) ?? 0)) {
            level.set(edge.to, next)
            changed = true
          }
        }
        if (!changed) break
      }
      const compLayouts = []
      for (const comp of components) {
        const ids = comp.slice().sort((a, b) => a.localeCompare(b, 'ru', { numeric: true }))
        const rows = new Map()
        for (const id of ids) {
          const lv = level.get(id) ?? 0
          if (!rows.has(lv)) rows.set(lv, [])
          rows.get(lv).push(id)
        }
        const levels = [...rows.keys()].sort((a, b) => a - b)
        const rowModels = levels.map(lv => {
          const row = rows.get(lv).map(id => byId.get(id))
          const rowW = row.length * GRAPH_NODE_WIDTH + (row.length - 1) * GRAPH_NODE_GAP_X
          const rowH = Math.max(...row.map(node => node.h))
          return { lv, row, rowW, rowH }
        })
        const compW = Math.max(...rowModels.map(row => row.rowW))
        const compH = rowModels.reduce((sum, row) => sum + row.rowH, 0)
          + (rowModels.length - 1) * GRAPH_NODE_GAP_Y
        let y = 0
        for (const row of rowModels) {
          let x = (compW - row.rowW) / 2
          for (const node of row.row) {
            node.x = x
            node.y = y
            x += GRAPH_NODE_WIDTH + GRAPH_NODE_GAP_X
          }
          y += row.rowH + GRAPH_NODE_GAP_Y
        }
        compLayouts.push({ comp, rows: rowModels, w: compW, h: compH })
      }
      const maxW = Math.max(GRAPH_MAX_CONTENT_WIDTH, ...compLayouts.map(comp => comp.w))
      let cursorX = 0
      let cursorY = 0
      let rowH = 0
      let totalW = 0
      let totalH = 0
      for (const block of compLayouts) {
        if (cursorX > 0 && cursorX + block.w > maxW) {
          cursorX = 0
          cursorY += rowH + GRAPH_COMPONENT_GAP
          rowH = 0
        }
        const dx = cursorX
        const dy = cursorY
        for (const id of block.comp) {
          const node = byId.get(id)
          node.x += dx
          node.y += dy
        }
        cursorX += block.w + GRAPH_COMPONENT_GAP
        rowH = Math.max(rowH, block.h)
        totalW = Math.max(totalW, dx + block.w)
        totalH = Math.max(totalH, dy + block.h)
      }
      const layoutEdges = edges.map(edge => ({
        ...edge, back: back.has(`${edge.from}>${edge.to}`), a: byId.get(edge.from), b: byId.get(edge.to),
      }))
      return {
        nodes, edges: layoutEdges, missing, missingCount, backEdges,
        width: Math.max(1, totalW), height: Math.max(1, totalH), components: compLayouts.length,
      }
    }
    function graphEdgePath(edge) {
      const a = edge?.a
      const b = edge?.b
      if (!a || !b) return ''
      const sx = a.x + a.w / 2
      const sy = a.y + a.h
      const tx = b.x + b.w / 2
      const ty = b.y
      const dy = Math.max(26, Math.abs(ty - sy) * 0.42)
      if (edge.back) {
        const side = sx <= tx ? 1 : -1
        return `M ${sx} ${sy} C ${sx + side * 90} ${sy + dy}, ${tx + side * 90} ${ty - dy}, ${tx} ${ty}`
      }
      return `M ${sx} ${sy} C ${sx} ${sy + dy}, ${tx} ${ty - dy}, ${tx} ${ty}`
    }
    function graphFilterPropositions(propositions, { query = '', status = 'all' } = {}) {
      const needle = normalizeGraphQuery(query)
      return (Array.isArray(propositions) ? propositions : []).filter(prop => {
        if (!prop || typeof prop.id !== 'string' || !prop.id) return false
        if (status && status !== 'all' && normalizeKnowledgeStatus(prop.status) !== status) return false
        if (!needle) return true
        return normalizeGraphQuery(prop.id).includes(needle) || normalizeGraphQuery(prop.text).includes(needle)
      })
    }
    function graphChainsFor(visibleIds, chains) {
      const ids = visibleIds instanceof Set ? visibleIds : new Set()
      return (Array.isArray(chains) ? chains : []).filter(chain => chain && typeof chain === 'object'
        && typeof chain.conclusion === 'string' && ids.has(chain.conclusion)
        && (Array.isArray(chain.premises) ? chain.premises : []).every(id => typeof id === 'string' && ids.has(id)))
    }
    function graphNodeLinks(chains, nodeId) {
      const prerequisites = []
      const dependents = []
      const add = (list, id) => { if (typeof id === 'string' && id && !list.includes(id)) list.push(id) }
      for (const chain of Array.isArray(chains) ? chains : []) {
        if (!chain || typeof chain !== 'object') continue
        if (chain.conclusion === nodeId) {
          for (const premise of Array.isArray(chain.premises) ? chain.premises : []) add(prerequisites, premise)
        }
        if (Array.isArray(chain.premises) && chain.premises.includes(nodeId)) add(dependents, chain.conclusion)
      }
      return { prerequisites, dependents }
    }
    function graphNodeHistory(practice, nodeId, lessonId = null) {
      const rows = (Array.isArray(practice) ? practice : []).filter(entry => {
        if (!entry || typeof entry !== 'object') return false
        if (!Array.isArray(entry.targets) || !entry.targets.includes(nodeId)) return false
        if (lessonId === null || lessonId === undefined) return true
        if (Array.isArray(entry.lessonIds) && entry.lessonIds.length > 0) return entry.lessonIds.includes(lessonId)
        return typeof entry.lesson === 'string' && entry.lesson === lessonId
      })
      return rows.sort((a, b) => {
        const x = dashboardTimeOf(a.at)
        const y = dashboardTimeOf(b.at)
        if (x === null && y === null) return 0
        if (x === null) return 1
        if (y === null) return -1
        return y - x
      })
    }
    function knowledgeNextStep(status) {
      return KNOWLEDGE_STATUSES[normalizeKnowledgeStatus(status)].next
    }
    function graphSourceRows(prop, sources, lessons, nodeIds = null, nodeLessonId = null) {
      const rows = new Map()
      const add = (lessonId, node) => {
        if (typeof lessonId !== 'string' || !lessonId) return
        const current = rows.get(lessonId)
        const nextNode = typeof node === 'string' && node ? node : (current?.node ?? null)
        rows.set(lessonId, { lessonId, node: nextNode })
      }
      for (const source of Array.isArray(sources) ? sources : []) {
        if (source && source.proposition === prop?.id) add(source.lesson, source.node)
      }
      for (const id of Array.isArray(prop?.lessonIds) ? prop.lessonIds : []) add(id, null)
      if (prop?.source && typeof prop.source === 'object') add(prop.source.lesson, prop.source.node)
      const knownNodes = Array.isArray(nodeIds) ? nodeIds : null
      return [...rows.values()].map(row => {
        const lesson = (Array.isArray(lessons) ? lessons : []).find(item => item?.id === row.lessonId)
        return {
          lessonId: row.lessonId, topic: lesson?.topic ?? null, missingLesson: !lesson, node: row.node,
          // Отсутствие узла проверяем только по плану выбранного урока (данные других уроков не отдаются).
          nodeMissing: Boolean(row.node && knownNodes && nodeLessonId
            && row.lessonId === nodeLessonId && !knownNodes.includes(row.node)),
        }
      })
    }
    function nodeRecentActivity(data, node, limit = 4) {
      const lessonId = data?.lesson?.id ?? null
      const linked = new Set()
      for (const source of Array.isArray(data?.sources) ? data.sources : []) {
        if (source && source.node === node?.id && typeof source.proposition === 'string'
          && (lessonId === null || source.lesson === lessonId)) linked.add(source.proposition)
      }
      for (const prop of Array.isArray(data?.propositions) ? data.propositions : []) {
        if (prop && prop.source && prop.source.node === node?.id && typeof prop.id === 'string'
          && (lessonId === null || prop.source.lesson === lessonId)) linked.add(prop.id)
      }
      const rows = []
      for (const probe of Array.isArray(node?.probes) ? node.probes : []) {
        rows.push({
          kind: 'probe', at: null, result: typeof probe?.result === 'string' ? probe.result : null,
          confidence: probe?.confidence ?? null, hints: null, problem: null,
        })
      }
      for (const entry of Array.isArray(data?.practice) ? data.practice : []) {
        const targets = Array.isArray(entry?.targets) ? entry.targets : []
        if (!targets.some(id => linked.has(id))) continue
        if (lessonId !== null) {
          if (Array.isArray(entry?.lessonIds) && entry.lessonIds.length > 0 && !entry.lessonIds.includes(lessonId)) continue
          if (Array.isArray(entry?.lessonIds) && entry.lessonIds.length === 0) continue
          if (!Array.isArray(entry?.lessonIds) && typeof entry?.lesson === 'string' && entry.lesson !== lessonId) continue
        }
        rows.push({
          kind: 'practice', at: entry.at ?? null, result: entry.solved === true ? 'верно' : 'НЕВЕРНО',
          confidence: entry.confidence ?? null, hints: entry.hints ?? null, problem: entry.problem ?? null,
        })
      }
      const time = value => {
        if (!value) return null
        const parsed = new Date(value).getTime()
        return Number.isFinite(parsed) ? parsed : null
      }
      rows.sort((a, b) => {
        const x = time(a.at)
        const y = time(b.at)
        if (x === null && y === null) return 0
        if (x === null) return 1
        if (y === null) return -1
        return y - x
      })
      return rows.slice(0, limit)
    }

    const DASHBOARD_STYLES = `
.dsl-page { --dsl-soft-success: var(--dsw-alias-state-success-tertiary, #e7f5ec); --dsl-soft-warn: var(--dsw-alias-state-warn-tertiary, #fff3d9); --dsl-soft-business: var(--dsw-alias-state-business-tertiary, #e9f1ff); --dsl-soft-idle: var(--dsw-alias-bg-module-platform, #eef1f5); --dsl-soft-error: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 12%, transparent); --dsl-ink-success: color-mix(in srgb, var(--dsw-alias-state-success-primary, #18794e) 55%, var(--dsw-alias-label-primary, #0f1115)); --dsl-ink-warn: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 55%, var(--dsw-alias-label-primary, #0f1115)); --dsl-ink-business: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2f6fe4) 55%, var(--dsw-alias-label-primary, #0f1115)); --dsl-ink-error: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b42318) 55%, var(--dsw-alias-label-primary, #0f1115)); height: 100%; overflow: auto; box-sizing: border-box; padding: 20px; color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-alias-bg-base, transparent); }
.dsl-inner { max-width: 1360px; margin: 0 auto; display: grid; gap: 14px; }
.dsl-head { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; justify-content: space-between; }
.dsl-title-row { display: flex; flex-direction: column; gap: 2px; }
.dsl-eyebrow { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--dsw-alias-label-secondary, #6b7280); font-weight: 600; }
.dsl-title { margin: 0; font-size: 22px; }
.dsl-status { font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.dsl-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); min-width: 160px; }
.dsl-field select { color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-alias-bg-layer-1, transparent); border: 1px solid var(--dsw-alias-border-l2, #cbd3de); border-radius: 8px; padding: 7px 9px; font: inherit; font-size: 13px; }
.dsl-btn { color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-alias-bg-layer-1, transparent); border: 1px solid var(--dsw-alias-border-l2, #cbd3de); border-radius: 8px; padding: 7px 12px; font: inherit; font-size: 13px; cursor: pointer; }
.dsl-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, #f0f2f5); }
.dsl-btn[aria-pressed="true"] { background: var(--dsw-alias-button-ghost-active-fill, #eef1f5); border-color: var(--dsw-alias-button-ghost-active-border, #cbd3de); }
.dsl-btn:disabled { opacity: .5; cursor: not-allowed; }
.dsl-btn-primary { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #2f6fe4)); border-color: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #2f6fe4)); color: var(--dsw-alias-label-primary-foreground, #fff); }
.dsl-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill, #2f6fe4)); border-color: var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill, #2f6fe4)); }
.dsl-card { background: var(--dsw-alias-bg-layer-1, transparent); border: 1px solid var(--dsw-alias-border-l1, #e4e8ee); border-radius: 12px; padding: 14px 16px; }
.dsl-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
.dsl-stat-label { font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-stat-value { font-size: 24px; font-weight: 600; margin-top: 4px; font-variant-numeric: tabular-nums; }
.dsl-stat-value small { font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-stat-note { font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); margin-top: 4px; }
.dsl-bar { height: 6px; background: var(--dsw-alias-bg-layer-2, #f0f2f5); border-radius: 99px; overflow: hidden; margin-top: 8px; }
.dsl-bar > span { display: block; height: 100%; background: var(--dsw-alias-brand-primary, #2f6fe4); border-radius: inherit; }
.dsl-next { border-left: 4px solid var(--dsw-alias-state-business-primary, #2f6fe4); display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; }
.dsl-next-label { font-size: 11px; text-transform: uppercase; letter-spacing: .07em; color: var(--dsw-alias-label-secondary, #6b7280); font-weight: 600; }
.dsl-next-text { margin-top: 3px; }
.dsl-tabs { display: flex; gap: 2px; overflow-x: auto; border-bottom: 1px solid var(--dsw-alias-border-l1, #e4e8ee); scrollbar-width: thin; }
.dsl-tab { border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary, #6b7280); padding: 9px 12px; font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap; }
.dsl-tab:hover { color: var(--dsw-alias-label-primary, inherit); }
.dsl-tab[aria-selected="true"] { color: var(--dsw-alias-label-primary, inherit); border-bottom-color: var(--dsw-alias-state-business-primary, #2f6fe4); font-weight: 600; }
.dsl-section { display: grid; gap: 12px; padding-top: 4px; }
.dsl-section-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start; justify-content: space-between; }
.dsl-h2 { margin: 0; font-size: 19px; }
.dsl-goal { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, #6b7280); max-width: 78ch; white-space: pre-wrap; }
.dsl-badge { display: inline-flex; align-items: center; gap: 4px; border-radius: 99px; padding: 2px 8px; font-size: 11px; font-weight: 600; background: var(--dsl-soft-idle); color: var(--dsw-alias-label-secondary, #61666b); border: 1px solid transparent; white-space: nowrap; }
.dsl-badge-done { color: var(--dsl-ink-success); background: var(--dsl-soft-success); }
.dsl-badge-review { color: var(--dsl-ink-warn); background: var(--dsl-soft-warn); }
.dsl-badge-progress { color: var(--dsl-ink-business); background: var(--dsl-soft-business); }
.dsl-badge-idle { color: var(--dsw-alias-label-secondary, #61666b); background: var(--dsl-soft-idle); }
.dsl-badge-error { color: var(--dsl-ink-error); background: var(--dsl-soft-error); }
.dsl-progress { display: grid; gap: 4px; }
.dsl-progress-row { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-current { border-left: 4px solid var(--dsw-alias-state-business-primary, #2f6fe4); display: grid; gap: 4px; }
.dsl-muted { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; }
.dsl-idea { padding: 0; overflow: hidden; }
.dsl-idea-head { width: 100%; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 11px 14px; background: transparent; border: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dsl-idea-head:hover { background: var(--dsw-alias-interactive-bg-hover, #f0f2f5); }
.dsl-idea-num { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; min-width: 20px; }
.dsl-idea-title { font-weight: 600; flex: 1; min-width: 140px; }
.dsl-chevron { color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-idea-body { padding: 12px 14px 14px 42px; border-top: 1px solid var(--dsw-alias-border-l1, #e4e8ee); display: grid; gap: 10px; }
.dsl-kv { display: grid; grid-template-columns: minmax(120px, 160px) 1fr; gap: 6px 12px; margin: 0; font-size: 13px; }
.dsl-kv dt { color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-kv dd { margin: 0; min-width: 0; }
.dsl-attempt { padding: 7px 9px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f0f2f5); margin-top: 5px; font-size: 12.5px; }
.dsl-ok { color: var(--dsl-ink-success); }
.dsl-bad { color: var(--dsl-ink-error); }
.dsl-empty { text-align: center; padding: 26px 18px; display: grid; gap: 8px; justify-items: center; }
.dsl-empty p { margin: 0; color: var(--dsw-alias-label-secondary, #6b7280); max-width: 64ch; }
.dsl-group-title { display: flex; align-items: center; gap: 8px; margin: 16px 0 6px; }
.dsl-group-title h3 { margin: 0; font-size: 14px; }
.dsl-item { display: flex; align-items: flex-start; gap: 12px; flex-wrap: wrap; }
.dsl-item-copy { flex: 1 1 240px; min-width: 0; }
.dsl-item-title { font-weight: 600; }
.dsl-inline-empty { padding: 8px 0; color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12.5px; }
.dsl-filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-bottom: 10px; }
.dsl-list { display: grid; gap: 8px; }
.dsl-graph-toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.dsl-graph-toolbar .dsl-field { min-width: 150px; }
.dsl-graph-toolbar input[type="search"] { color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-alias-bg-layer-1, transparent); border: 1px solid var(--dsw-alias-border-l2, #cbd3de); border-radius: 8px; padding: 7px 9px; font: inherit; font-size: 13px; }
.dsl-graph-legend { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.dsl-graph-layout { --dsl-graph-h: 560px; display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 14px; align-items: start; }
.dsl-graph-stage { position: relative; height: var(--dsl-graph-h, 560px); min-height: 360px; overflow: hidden; background: var(--dsw-alias-bg-layer-1, transparent); border: 1px solid var(--dsw-alias-border-l1, #e4e8ee); border-radius: 12px; touch-action: pan-y; cursor: grab; }
.dsl-graph-stage:active { cursor: grabbing; }
.dsl-graph-side { max-height: var(--dsl-graph-h, 560px); overflow: auto; }
.dsl-sr { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.dsl-graph-node { cursor: pointer; outline: none; }
.dsl-graph-node rect { stroke-width: 1.4; transition: stroke-width .12s ease, stroke .12s ease; }
.dsl-graph-node:hover rect { stroke-width: 2.2; }
.dsl-graph-node[aria-pressed="true"] rect { stroke: var(--dsw-alias-state-business-primary, #2f6fe4); stroke-width: 2.8; }
.dsl-graph-node:focus rect, .dsl-graph-node:focus-visible rect { stroke: var(--dsw-alias-state-business-primary, #2f6fe4); stroke-width: 3.2; }
.dsl-graph-node text { font-family: "Segoe UI", system-ui, sans-serif; pointer-events: none; }
.dsl-graph-node .dsl-node-id { font-size: 11px; font-weight: 700; fill: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-graph-node .dsl-node-status { font-size: 10.5px; font-weight: 700; }
.dsl-graph-node .dsl-node-text { font-size: 12.5px; fill: var(--dsw-alias-label-primary, inherit); }
.dsl-graph-node-learned rect { fill: var(--dsl-soft-success); stroke: var(--dsw-alias-state-success-primary, #18794e); }
.dsl-graph-node-learned .dsl-node-status { fill: var(--dsl-ink-success); }
.dsl-graph-node-review rect { fill: var(--dsl-soft-warn); stroke: var(--dsw-alias-state-warn-primary, #f59e0b); }
.dsl-graph-node-review .dsl-node-status { fill: var(--dsl-ink-warn); }
.dsl-graph-node-unchecked rect { fill: var(--dsl-soft-idle); stroke: var(--dsw-alias-state-idle-primary, #667180); }
.dsl-graph-node-unchecked .dsl-node-status { fill: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-graph-edge { fill: none; stroke: var(--dsw-alias-label-secondary, #8fa0b5); stroke-width: 1.6; vector-effect: non-scaling-stroke; }
.dsl-graph-edge-back { stroke: var(--dsl-ink-warn, var(--dsw-alias-state-warn-primary, #8f5600)); stroke-dasharray: 6 4; }
.dsl-graph-arrow { fill: var(--dsw-alias-label-secondary, #8fa0b5); }
.dsl-warning { padding: 10px 12px; border-radius: 8px; background: var(--dsl-soft-warn); color: var(--dsl-ink-warn); border: 1px solid var(--dsw-alias-state-warn-primary, #f59e0b); font-size: 12.5px; }
.dsl-graph-list-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.dsl-graph-list-row .dsl-item-copy { flex: 1 1 240px; }
.dsl-detail-block { border-top: 1px solid var(--dsw-alias-border-l1, #e4e8ee); margin-top: 10px; padding-top: 8px; }
.dsl-detail-block h4 { margin: 0 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-detail-links { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; }
.dsl-reminders { display: grid; gap: 8px; }
.dsl-reminder-title { display: grid; gap: 2px; }
.dsl-reminder-heading { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.dsl-reminder-form { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.dsl-reminder-form input { color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-alias-bg-layer-1, transparent); border: 1px solid var(--dsw-alias-border-l2, #cbd3de); border-radius: 8px; padding: 7px 9px; font: inherit; font-size: 13px; }
.dsl-reminder-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; }
@media (max-width: 900px) { .dsl-graph-layout { grid-template-columns: 1fr; } .dsl-graph-side { max-height: none; } }
.dsl-progress-section { display: grid; gap: 12px; }
.dsl-progress-summary { display: flex; flex-wrap: wrap; gap: 8px 18px; align-items: baseline; font-size: 13px; }
.dsl-chart-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.dsl-chart-card { min-width: 0; display: grid; gap: 4px; align-content: start; }
.dsl-chart-title { margin: 0; font-size: 14px; }
.dsl-chart-hint { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 11.5px; }
.dsl-chart-svg { width: 100%; height: auto; display: block; overflow: visible; }
.dsl-chart-gridline { stroke: var(--dsw-alias-border-l1, #e4e8ee); stroke-width: 1; }
.dsl-chart-axis { fill: var(--dsw-alias-label-secondary, #6b7280); font-size: 10px; }
.dsl-chart-point { cursor: pointer; outline: none; }
.dsl-chart-bar { fill: var(--dsw-alias-brand-primary, #2f6fe4); opacity: .8; }
.dsl-chart-point:hover .dsl-chart-bar, .dsl-chart-bar.is-selected { opacity: 1; }
.dsl-chart-point:focus-visible .dsl-chart-bar, .dsl-chart-bar.is-selected { stroke: var(--dsw-alias-label-primary, #111); stroke-width: 2; }
.dsl-chart-line { fill: none; stroke: var(--dsw-alias-brand-primary, #2f6fe4); stroke-width: 2; }
.dsl-chart-dot { fill: var(--dsw-alias-bg-layer-1, #fff); stroke: var(--dsw-alias-brand-primary, #2f6fe4); stroke-width: 2; cursor: pointer; outline: none; }
.dsl-chart-dot:hover, .dsl-chart-dot.is-selected { fill: var(--dsw-alias-brand-primary, #2f6fe4); }
.dsl-chart-dot:focus-visible { stroke: var(--dsw-alias-label-primary, #111); stroke-width: 3; }
.dsl-chart-point-label { fill: var(--dsw-alias-label-secondary, #6b7280); font-size: 9px; }
.dsl-chart-caption { min-height: 20px; margin-top: 8px; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-chart-caption strong { color: var(--dsw-alias-label-primary, inherit); }
.dsl-hbars { display: grid; gap: 8px; }
.dsl-hbar-row { display: grid; grid-template-columns: minmax(96px, 150px) minmax(0, 1fr) auto; gap: 8px; align-items: center; font-size: 12px; }
.dsl-hbar-btn { width: 100%; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; padding: 4px 6px; border-radius: 8px; cursor: pointer; }
.dsl-hbar-btn:hover { background: var(--dsw-alias-interactive-bg-hover, #f0f2f5); }
.dsl-hbar-btn[aria-pressed="true"] { background: var(--dsw-alias-button-ghost-active-fill, #e9f1ff); }
.dsl-hbar-label { min-width: 0; overflow-wrap: anywhere; }
.dsl-hbar-track { height: 8px; border-radius: 99px; background: var(--dsw-alias-bg-layer-2, #f0f2f5); overflow: hidden; }
.dsl-hbar-fill { display: block; height: 100%; border-radius: inherit; background: var(--dsw-alias-brand-primary, #2f6fe4); }
.dsl-hbar-fill.dsl-hbar-done, .dsl-hbar-fill.dsl-hbar-learned { background: var(--dsw-alias-state-success-primary, #18794e); }
.dsl-hbar-fill.dsl-hbar-review { background: var(--dsw-alias-state-warn-primary, #8f5600); }
.dsl-hbar-fill.dsl-hbar-idle { background: var(--dsw-alias-state-idle-primary, #667180); }
.dsl-hbar-value { white-space: nowrap; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-skeleton { background: linear-gradient(90deg, var(--dsw-alias-bg-layer-2, #f0f2f5) 25%, var(--dsw-alias-border-l1, #e4e8ee) 37%, var(--dsw-alias-bg-layer-2, #f0f2f5) 63%); background-size: 400% 100%; border-radius: 8px; animation: dsl-shimmer 1.4s ease infinite; }
.dsl-skeleton-stat { height: 86px; }
.dsl-skeleton-card { display: grid; gap: 8px; padding: 18px 16px; }
.dsl-skeleton-title { height: 18px; width: 42%; }
.dsl-skeleton-line { height: 12px; width: 100%; }
.dsl-skeleton-short { width: 66%; }
@keyframes dsl-shimmer { from { background-position: 100% 50%; } to { background-position: 0 50%; } }
.dsl-btn, .dsl-tab, .dsl-idea-head, .dsl-hbar-btn { transition: background-color .12s ease, border-color .12s ease, color .12s ease; }
@media (max-width: 520px) { .dsl-head { align-items: stretch; } .dsl-controls { width: 100%; } .dsl-field { flex: 1 1 140px; min-width: 0; } }
@media (max-width: 760px) { .dsl-chart-grid { grid-template-columns: 1fr; } .dsl-hbar-row { grid-template-columns: minmax(80px, 120px) minmax(0, 1fr) auto; } }
.dsl-error { border-color: var(--dsw-alias-state-error-primary, #b42318); background: var(--dsl-soft-error); color: var(--dsl-ink-error); }
.dsl-link { border: 0; background: transparent; padding: 0; color: var(--dsw-alias-link, #2f6fe4); font: inherit; text-decoration: underline; cursor: pointer; text-align: left; }
.dsl-page :focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #2f6fe4); outline-offset: 2px; border-radius: 6px; }
.dsl-page ::placeholder { color: var(--dsw-alias-label-tertiary, #8a8f98); opacity: 1; }
@media (max-width: 640px) { .dsl-page { padding: 12px; } .dsl-kv { grid-template-columns: 1fr; } .dsl-idea-body { padding-left: 14px; } }
@media (prefers-reduced-motion: reduce) { .dsl-page *, .dsl-page *::before, .dsl-page *::after { transition: none !important; animation: none !important; } }
`

    function RemindersCard({ data, loading, error, busy, notice, submit }) {
      const config = data && typeof data.config === 'object' ? data.config : null
      const [time, setTime] = React.useState(config?.time || '09:00')
      const [timeZone, setTimeZone] = React.useState(config?.timeZone || browserReminderTimeZone())
      const synced = React.useRef('')
      const syncKey = `${config?.time || ''}|${config?.timeZone || ''}`
      React.useEffect(() => {
        if (synced.current === syncKey) return
        synced.current = syncKey
        if (config?.time) setTime(config.time)
        if (config?.timeZone) setTimeZone(config.timeZone)
      }, [syncKey])
      const meta = reminderStatusMeta(data)
      const state = data && typeof data === 'object' ? data.state : ''
      const available = data?.available === true
      const enabled = config?.enabled === true
      const taskLines = reminderTaskLines(data?.task)
      const stateLines = []
      if (data && state === 'active' && config?.time) {
        stateLines.push(`Включено: ежедневно в ${config.time} (${config.timeZone || 'часовой пояс не указан'}).`)
      } else if (data && state === 'disabled') {
        stateLines.push('Напоминание выключено.')
      } else if (data && state === 'unavailable') {
        stateLines.push(data.reason || 'Сервис расписания недоступен — напоминания нельзя включить.')
      } else if (data && state === 'orphaned') {
        stateLines.push('Напоминание включено в настройках, но задание в расписании не найдено (удалено или завершено вне страницы). Нажмите «Сохранить», чтобы создать его заново.')
      } else if (data && state === 'paused') {
        stateLines.push('Задание напоминания на паузе (поставлено вне страницы). Нажмите «Сохранить», чтобы возобновить его.')
      } else if (data && state === 'error') {
        stateLines.push(data.reason || 'Не удалось прочитать расписание задач — статус напоминания неизвестен.')
      }
      if (data && !data.hasLessons && state !== 'active') {
        stateLines.push('В этой папке пока нет уроков — напоминание можно включить после первого урока.')
      }
      const fieldRow = available
        ? h('div', { className: 'dsl-reminder-form' },
            h('label', { className: 'dsl-field' }, 'Время (ежедневно)',
              h('input', {
                type: 'time', value: time, step: 1, disabled: Boolean(busy),
                'aria-label': 'Время ежедневного напоминания',
                onChange: event => setTime(event.target.value),
              })),
            h('label', { className: 'dsl-field', style: { minWidth: 220 } }, 'Часовой пояс (IANA)',
              h('input', {
                type: 'text', value: timeZone, disabled: Boolean(busy), spellCheck: false,
                placeholder: 'Europe/Moscow', 'aria-label': 'Часовой пояс напоминания',
                onChange: event => setTimeZone(event.target.value),
              })),
            h('div', { className: 'dsl-reminder-actions' },
              h('button', {
                type: 'button', className: 'dsl-btn', disabled: Boolean(busy),
                onClick: () => setTimeZone(browserReminderTimeZone()),
              }, 'Мой часовой пояс'),
              h('button', {
                type: 'button', className: 'dsl-btn dsl-btn-primary', disabled: Boolean(busy),
                onClick: () => submit(enabled ? 'update' : 'enable', { time, timeZone }),
              }, enabled ? 'Сохранить' : 'Включить'),
              enabled ? h('button', {
                type: 'button', className: 'dsl-btn', disabled: Boolean(busy),
                onClick: () => submit('disable', { time, timeZone }),
              }, 'Выключить') : null))
        : null
      return h('section', { className: 'dsl-card dsl-reminders', 'aria-label': 'Напоминания о повторении' },
        h('div', { className: 'dsl-section-head' },
          h('div', { className: 'dsl-reminder-title' },
            h('span', { className: 'dsl-next-label' }, 'Напоминания о повторении'),
            h('div', { className: 'dsl-reminder-heading' },
              h('h2', { className: 'dsl-h2' }, 'Ежедневное напоминание'),
              h('span', { className: 'dsl-badge dsl-badge-' + meta.kind }, meta.label))),
          loading ? h('span', { className: 'dsl-status', role: 'status', 'aria-live': 'polite' }, 'Загрузка…') : null),
        h('p', { className: 'dsl-muted', style: { margin: '6px 0 0' } },
          'Одно напоминание на эту рабочую папку: в выбранное время Harness попросит репетитора проверить сроки повторения и предложить короткую практику. '
          + 'По умолчанию выключено. Доставка идёт только при запущенном Harness; после простоя срабатывает только последнее пропущенное время. '
          + 'Напоминание — сообщение модели: оно не меняет урок и не отвечает за ученика.'),
        stateLines.map((line, index) => h('p', {
          key: 'state-' + index, role: 'status', className: 'dsl-muted', style: { margin: '4px 0 0' },
        }, line)),
        taskLines.map((line, index) => h('p', {
          key: 'task-' + index, className: 'dsl-muted', style: { margin: '4px 0 0' },
        }, line)),
        fieldRow,
        notice ? h('p', {
          role: 'status', 'aria-live': 'polite', className: 'dsl-status', style: { margin: '4px 0 0' },
        }, notice) : null,
        error ? h('p', {
          role: 'alert', className: 'dsl-warning dsl-error', style: { margin: '4px 0 0' },
        }, error) : null)
    }

    function ReviewSection({ data, now, onPractice, onTab, locked, lessons }) {
      const overview = dashboardSummary(data)
      const scopeAll = data?.summary?.scope === 'all'
      const scopeId = scopeAll ? null : (data?.lesson?.id ?? null)
      const all = Array.isArray(data?.propositions) ? data.propositions : []
      const groups = dashboardReviewGroups(all, { lessonId: scopeId, now })
      if (!overview.hasLesson) {
        return h('div', { className: 'dsl-card dsl-empty' },
          h('h2', { className: 'dsl-h2' }, 'Нет урока'),
          h('p', {}, 'Выберите рабочую папку с уроком или начните урок в чате — тогда здесь появятся сроки повторения.'))
      }
      if (propositionsInScope(all, scopeId).length === 0) {
        return h('div', { className: 'dsl-card dsl-empty' },
          h('h2', { className: 'dsl-h2' }, scopeAll ? 'В графе пока нет идей' : 'Урок ещё не в графе знаний'),
          h('p', {}, scopeAll
            ? 'Повторения появятся после сохранения уроков в граф знаний. Сейчас доступны шаги урока и диагностика.'
            : 'Повторения появятся после итогового пересказа и сохранения урока в граф. Сейчас доступны шаги урока и диагностика.'),
          h('button', { type: 'button', className: 'dsl-btn', onClick: () => onTab('learning') }, 'К обучению'))
      }
      const group = (key, title, empty) => h('section', { key, className: 'dsl-review-group', 'aria-label': title },
        h('div', { className: 'dsl-group-title' },
          h('h3', {}, title),
          h('span', { className: 'dsl-badge dsl-badge-idle' }, String(groups[key].length))),
        groups[key].length > 0
          ? groups[key].map((prop, index) => {
              const badge = knowledgeBadge(prop.status)
              const due = dashboardTimeOf(prop.review?.due)
              return h('article', { key: prop.id || `prop-${index}`, className: 'dsl-card dsl-item' },
                h('span', { className: 'dsl-badge dsl-badge-' + badge.kind }, `${badge.symbol} ${badge.label}`),
                h('div', { className: 'dsl-item-copy' },
                  h('div', { className: 'dsl-item-title' }, prop.text || prop.id),
                  h('div', { className: 'dsl-muted' },
                    `${prop.id} · ${due !== null
                      ? `срок: ${formatDashboardDate(prop.review.due, { year: true })}`
                      : 'срок ещё не назначен'}`),
                  h('div', { className: 'dsl-muted' }, reviewReason(prop, now))),
                h('button', {
                  type: 'button', className: 'dsl-btn', disabled: Boolean(locked),
                  onClick: () => onPractice({
                    ...practiceLessonFor(data, lessons, prop.lessonIds),
                    propositionId: prop.id, propositionText: prop.text,
                  }),
                }, 'Потренироваться'))
            })
          : h('div', { className: 'dsl-inline-empty' }, empty))
      return h('section', { className: 'dsl-section', 'aria-label': 'Повторение' },
        h('div', { className: 'dsl-section-head' },
          h('div', {},
            h('h2', { className: 'dsl-h2' }, 'Повторение'),
            h('p', { className: 'dsl-goal' },
              '«Просрочено» — срок раньше начала текущих суток; «Сегодня» — срок в текущих сутках; «Предстоящие» — срок позже их конца. '
              + 'Изученная идея может оказаться в «Сегодня» или «Предстоящих»: это её срок, а не статус. '
              + '«Срок не назначен» — проверено, но валидного срока нет. «Ещё не проверялось» — практики не было. '
              + 'Границы суток — по локальному времени браузера.'),
            h('p', { className: 'dsl-muted' },
              `Охват: ${scopeAll ? 'все уроки папки' : `урок «${data?.lesson?.topic || data?.lesson?.id}»`}.`))),
        group('overdue', 'Просрочено', 'Просроченных повторений нет.'),
        group('today', 'Сегодня', 'На сегодня повторений нет.'),
        group('upcoming', 'Предстоящие', 'Плановых повторений впереди нет.'),
        group('unscheduled', 'Срок не назначен', 'Проверенных идей без срока повторения нет.'),
        group('unchecked', 'Ещё не проверялось', 'Все идеи охвата уже проверялись практикой.'))
    }

    function ErrorsSection({ data, onPractice, locked, lessons }) {
      const scopeAll = data?.summary?.scope === 'all'
      const lesson = data?.lesson ?? null
      const groups = Array.isArray(data?.errorsByIdea) ? data.errorsByIdea : []
      const debt = planDebtNodes(lesson)
      const items = groups.map((group, index) => {
        const last = group?.last && typeof group.last === 'object' ? group.last : {}
        const count = typeof group?.errors === 'number' ? group.errors : 0
        return h('article', { key: `${String(group?.id ?? 'error')}-${index}`, className: 'dsl-card dsl-item' },
          h('span', { className: 'dsl-badge dsl-badge-error' },
            `✕ ${count} ${pluralRu(count, 'ошибка', 'ошибки', 'ошибок')}`),
          h('div', { className: 'dsl-item-copy' },
            h('div', { className: 'dsl-item-title' }, group?.text || group?.id),
            h('div', { className: 'dsl-muted' },
              `${group?.id} · последняя попытка: ${formatDashboardDate(last.at)} · уверенность: ${formatDashboardConfidence(last.confidence)}`
              + (last.hints > 0 ? ` · подсказок: ${last.hints}` : '')),
            h('div', { className: 'dsl-muted' }, last.problem || 'Условие задачи не сохранено')),
          h('button', {
            type: 'button', className: 'dsl-btn', disabled: Boolean(locked),
            onClick: () => onPractice({
              ...practiceLessonFor(data, lessons, group?.lessonIds),
              propositionId: group?.id, propositionText: group?.text,
            }),
          }, 'Повторить'))
      })
      const debtItems = debt.map((node, index) => h('article', {
        key: 'debt-' + (node.id ?? index), className: 'dsl-card dsl-item',
      },
        h('span', { className: 'dsl-badge dsl-badge-review' },
          '↻ Пробел урока'
          + ((node.debt ?? 0) > 0 ? ` · долг: ${node.debt}` : '')
          + (node.needsReexplain ? ' · нужно объяснение' : '')),
        h('div', { className: 'dsl-item-copy' },
          h('div', { className: 'dsl-item-title' }, node.title || node.id),
          h('div', { className: 'dsl-muted' },
            `шаг ${node.id}${node.needsReexplain ? ' · нужно объяснение другим способом' : ''}`),
          h('div', { className: 'dsl-muted' }, `Следующее действие: ${planStepNextAction(node)}`)),
        lesson
          ? h('button', {
              type: 'button', className: 'dsl-btn', disabled: Boolean(locked),
              onClick: () => onPractice({ lessonId: lesson.id, lessonTopic: lesson.topic }),
            }, 'Повторить в чате')
          : null))
      const empty = items.length === 0 && debtItems.length === 0
      return h('section', { className: 'dsl-section', 'aria-label': 'Ошибки' },
        h('div', { className: 'dsl-section-head' },
          h('div', {},
            h('h2', { className: 'dsl-h2' }, 'Ошибки'),
            h('p', { className: 'dsl-goal' },
              'Неуспешные практики, сгруппированные по идее; показаны последняя попытка и условие задачи. '
              + 'Ошибки шагов плана урока (долг после неверного ответа) вынесены отдельно.'),
            h('p', { className: 'dsl-muted' },
              `Охват: ${scopeAll ? 'все уроки папки' : lesson ? `урок «${lesson.topic || lesson.id}»` : 'нет урока'} · период задаётся в шапке.`))),
        items.length > 0 ? h('div', { className: 'dsl-list' }, ...items) : null,
        debtItems.length > 0
          ? h('div', { className: 'dsl-group-title' },
              h('h3', {}, 'Пробелы плана урока'),
              h('span', { className: 'dsl-badge dsl-badge-review' }, String(debtItems.length)))
          : null,
        debtItems.length > 0 ? h('div', { className: 'dsl-list' }, ...debtItems) : null,
        scopeAll
          ? h('p', { className: 'dsl-muted' },
              'Ошибки шагов плана показаны только для выбранного урока: выберите урок в шапке.')
          : null,
        empty
          ? h('div', { className: 'dsl-card dsl-empty' },
              h('h2', { className: 'dsl-h2' }, 'Ошибок пока нет'),
              h('p', {}, 'Они появятся после неуспешных практик или ошибок в проверках шагов. Это нормальное состояние в начале обучения.'))
          : null)
    }

    function HistorySection({ data, period, now, lessons }) {
      const [result, setResult] = React.useState('all')
      const [lessonFilter, setLessonFilter] = React.useState('current')
      const scopeAll = data?.summary?.scope === 'all' || !data?.lesson
      const currentId = data?.lesson?.id ?? null
      const lessonId = scopeAll || lessonFilter === 'all' ? null : currentId
      const rows = dashboardHistoryRows(data, { lessonId, period, result, now })
      const lessonTitle = id => {
        const row = (Array.isArray(lessons) ? lessons : []).find(item => item?.id === id)
        return row?.topic || id
      }
      const filters = h('div', { className: 'dsl-filters', role: 'group', 'aria-label': 'Фильтры истории' },
        h('label', { className: 'dsl-field' }, 'Урок',
          h('select', {
            value: scopeAll ? 'all' : lessonFilter, 'aria-label': 'Фильтр истории по уроку',
            disabled: scopeAll || !data?.lesson,
            onChange: event => setLessonFilter(event.target.value),
          }, scopeAll || !data?.lesson
            ? [h('option', { key: 'all', value: 'all' }, 'Все уроки папки')]
            : [
                h('option', { key: 'current', value: 'current' }, 'Выбранный урок'),
                h('option', { key: 'all', value: 'all' }, 'Все уроки папки'),
              ])),
        h('label', { className: 'dsl-field' }, 'Результат',
          h('select', {
            value: result, 'aria-label': 'Фильтр истории по результату',
            onChange: event => setResult(event.target.value),
          }, ...HISTORY_RESULTS.map(item => h('option', { key: item.value, value: item.value }, item.label)))),
        h('div', { className: 'dsl-muted', style: { paddingBottom: 8 } },
          `Период задаётся в шапке: ${dashboardPeriodLabel(period)}.`))
      const list = rows.map((row, index) => {
        const meta = HISTORY_RESULT_META[row.result] ?? HISTORY_RESULT_META.unfinished
        const lessonText = row.lessonIds.length > 0
          ? row.lessonIds.map(lessonTitle).join(', ')
          : 'урок не определён (старая запись)'
        return h('article', { key: `row-${index}`, className: 'dsl-card dsl-item' },
          h('span', { className: 'dsl-badge dsl-badge-' + meta.kind }, `${meta.symbol} ${meta.label}`),
          h('div', { className: 'dsl-item-copy' },
            h('div', { className: 'dsl-muted' }, `${formatDashboardDate(row.at)} · ${lessonText}`),
            h('div', { className: 'dsl-muted' }, row.kind === 'practice'
              ? `уверенность: ${formatDashboardConfidence(row.confidence)}${row.hints > 0 ? ` · подсказок: ${row.hints}` : ''}`
              : `${row.result === 'waiting' ? 'ответ ожидает оценки репетитора' : 'попытка не завершена (ответа нет)'}${row.hints > 0 ? ` · подсказок: ${row.hints}` : ''}`),
            h('div', { className: 'dsl-item-title' }, row.problem || 'Условие задачи не сохранено'),
            row.ideas.length > 0
              ? h('div', { className: 'dsl-muted' },
                  row.ideas.map(idea => (idea.text ? `${idea.id} · ${idea.text}` : idea.id)).join('; '))
              : h('div', { className: 'dsl-muted' }, row.kind === 'attempt'
                  ? 'Идеи появятся после оценки практики.'
                  : 'Связь с идеей не сохранена.')))
      })
      return h('section', { className: 'dsl-section', 'aria-label': 'История' },
        h('div', { className: 'dsl-section-head' },
          h('div', {},
            h('h2', { className: 'dsl-h2' }, 'История'),
            h('p', { className: 'dsl-goal' },
              'Практики и незавершённые попытки за выбранный период и охват. Время сохраняется у практики и попыток; '
              + 'диагностика и проверки шагов время и результат не сохраняют (отдельного журнала событий в 0.4.0 нет), поэтому в историю не входят.'))),
        filters,
        rows.length > 0
          ? h('div', { className: 'dsl-list' }, ...list)
          : h('div', { className: 'dsl-card dsl-empty' },
              h('h2', { className: 'dsl-h2' }, 'Нет записей за этот период'),
              h('p', {}, 'Попробуйте увеличить период в шапке или изменить фильтр. История практики появится после первых оценённых задач и попыток.')))
    }

    function GraphSection({ data, lessons, now, onPractice, onTab, locked, scopeKey, focusNode, onFocusConsumed }) {
      const [selectedId, setSelectedId] = React.useState(null)
      const [query, setQuery] = React.useState('')
      const [statusFilter, setStatusFilter] = React.useState('all')
      const [mode, setMode] = React.useState('auto')
      const [view, setView] = React.useState(resetGraphView)
      const svgRef = React.useRef(null)
      const drag = React.useRef(null)

      const overview = dashboardSummary(data)
      const scopeAll = data?.summary?.scope === 'all'
      const scopeId = scopeAll ? null : (data?.lesson?.id ?? null)
      const propositions = Array.isArray(data?.propositions) ? data.propositions : []
      const chains = Array.isArray(data?.chains) ? data.chains : []
      const scopeProps = React.useMemo(() => propositionsInScope(propositions, scopeId), [propositions, scopeId])
      const scopeIds = React.useMemo(
        () => new Set(scopeProps.map(prop => prop?.id).filter(id => typeof id === 'string' && id)), [scopeProps])
      // Раскладка охвата — для компонентов и циклов. Битые ссылки считаем по всем утверждениям
      // папки: связь с другим (не выбранным) уроком — не ошибка, а узел вне охвата.
      const scopeLayout = React.useMemo(
        () => buildGraphLayout(scopeProps, graphChainsFor(scopeIds, chains)), [scopeProps, scopeIds, chains])
      const missingInfo = React.useMemo(() => {
        const allIds = new Set(propositions.map(prop => prop?.id).filter(id => typeof id === 'string' && id))
        const list = []
        let count = 0
        for (const chain of chains) {
          if (!chain || typeof chain !== 'object') continue
          for (const premise of Array.isArray(chain.premises) ? chain.premises : []) {
            if (typeof premise !== 'string' || !premise) continue
            const conclusion = typeof chain.conclusion === 'string' ? chain.conclusion : ''
            if (allIds.has(premise) && allIds.has(conclusion)) continue
            // В охвате одного урока показываем только ссылки, касающиеся его узлов:
            // поломка в другом уроке не относится к выбранному графу.
            if (scopeId !== null && !scopeIds.has(premise) && !scopeIds.has(conclusion)) continue
            count += 1
            if (list.length < 20) list.push(`${premise}→${conclusion || '?'}`)
          }
        }
        return { count, list }
      }, [propositions, chains, scopeId, scopeIds])
      const visible = React.useMemo(
        () => graphFilterPropositions(scopeProps, { query, status: statusFilter }), [scopeProps, query, statusFilter])
      const visibleIds = React.useMemo(() => new Set(visible.map(prop => prop.id)), [visible])
      const scopeNodeCount = scopeLayout.nodes.length
      const large = scopeNodeCount > GRAPH_LARGE_NODE_LIMIT
      const effectiveMode = mode === 'auto' ? (large ? 'list' : 'schema') : mode
      const layout = React.useMemo(
        () => (effectiveMode === 'schema' ? buildGraphLayout(visible, graphChainsFor(visibleIds, chains)) : null),
        [effectiveMode, visible, visibleIds, chains])

      React.useEffect(() => {
        drag.current = null
        setSelectedId(null)
        setQuery('')
        setStatusFilter('all')
        setMode('auto')
        setView(resetGraphView())
      }, [scopeKey])

      React.useEffect(() => {
        setView(resetGraphView())
      }, [query, statusFilter])

      React.useEffect(() => {
        if (!focusNode) return
        const exists = propositionsInScope(propositions, scopeId).some(prop => prop?.id === focusNode)
        if (exists) {
          setSelectedId(focusNode)
          setQuery('')
          setStatusFilter('all')
        }
        if (typeof onFocusConsumed === 'function') onFocusConsumed()
      }, [focusNode, scopeKey, propositions.length])

      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const onResize = () => setView(resetGraphView())
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [])

      React.useEffect(() => {
        const el = svgRef.current
        if (!el || !layout || typeof el.addEventListener !== 'function') return undefined
        const onWheel = event => {
          if (!event.deltaY) return
          // Обычное колесо прокручивает страницу; масштаб графа — с Ctrl/⌘ (как в браузерных картах).
          if (!event.ctrlKey && !event.metaKey) return
          event.preventDefault()
          const rect = el.getBoundingClientRect()
          const fit = graphViewportFit(rect, layout)
          const pointX = (event.clientX - rect.left - fit.offsetX) / fit.scale - GRAPH_VIEW_PADDING
          const pointY = (event.clientY - rect.top - fit.offsetY) / fit.scale - GRAPH_VIEW_PADDING
          const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
          setView(current => zoomGraphAt(current, factor, pointX, pointY))
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => el.removeEventListener('wheel', onWheel)
      }, [layout])

      const zoomBy = factor => {
        if (!layout) return
        setView(current => zoomGraphAt(current, factor, layout.width / 2, layout.height / 2))
      }
      const selectNode = id => {
        setSelectedId(id)
        if (id && !visibleIds.has(id)) {
          setQuery('')
          setStatusFilter('all')
        }
      }
      const pointerDown = event => {
        if (event.button !== undefined && event.button !== 0) return
        // Захват указателя включаем только после порога движения: иначе click по узлу
        // уходил бы на контейнер и выбор узла мышью не срабатывал.
        drag.current = {
          pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
          x: event.clientX, y: event.clientY, moved: false,
        }
      }
      const pointerMove = event => {
        const state = drag.current
        if (!state || state.pointerId !== event.pointerId) return
        if (event.buttons !== undefined && (event.buttons & 1) === 0) {
          drag.current = null
          return
        }
        if (!state.moved) {
          const distance = Math.hypot(event.clientX - state.startX, event.clientY - state.startY)
          if (distance < 4) return
          state.moved = true
          try { event.currentTarget.setPointerCapture?.(event.pointerId) } catch { /* без захвата указателя */ }
        }
        const dx = event.clientX - state.x
        const dy = event.clientY - state.y
        state.x = event.clientX
        state.y = event.clientY
        let scale = 1
        const rect = svgRef.current?.getBoundingClientRect?.()
        if (rect && layout) scale = graphViewportFit(rect, layout).scale
        setView(current => panGraphView(current, dx / scale, dy / scale))
      }
      const pointerEnd = event => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null
      }

      const warningParts = []
      if (scopeLayout.backEdges.length > 0) {
        warningParts.push(`обнаружен цикл: ${scopeLayout.backEdges.slice(0, 3).map(edge => `${edge.from} → ${edge.to}`).join(', ')}${scopeLayout.backEdges.length > 3 ? ` и ещё ${scopeLayout.backEdges.length - 3}` : ''}`)
      }
      if (missingInfo.count > 0) {
        warningParts.push(`ссылок на отсутствующие узлы: ${missingInfo.count}${missingInfo.list.length
          ? ` (${missingInfo.list.slice(0, 2).join(', ')}${missingInfo.list.length > 2 ? '…' : ''})` : ''}`)
      }
      if (large) {
        warningParts.push(`граф большой: ${scopeNodeCount} узлов; ${effectiveMode === 'list' ? 'показан список' : 'схема может работать медленно'}; используйте поиск и фильтр статусов`)
      }

      if (!overview.hasLesson) {
        return h('div', { className: 'dsl-card dsl-empty' },
          h('h2', { className: 'dsl-h2' }, 'Нет урока'),
          h('p', {}, 'Выберите рабочую папку с уроком или начните урок в чате — здесь появится граф утверждений.'))
      }
      if (scopeNodeCount === 0) {
        return h('div', { className: 'dsl-card dsl-empty' },
          h('h2', { className: 'dsl-h2' }, scopeAll ? 'В графе пока нет идей' : 'Урок ещё не сохранён в граф'),
          h('p', {}, scopeAll
            ? 'Утверждения появятся после сохранения уроков в граф знаний через итоговый пересказ.'
            : 'Утверждения появятся после итогового пересказа и сохранения урока. Сейчас доступны шаги урока и диагностика.'),
          h('button', { type: 'button', className: 'dsl-btn', onClick: () => onTab('learning') }, 'К обучению'))
      }

      const selectedProp = selectedId ? scopeProps.find(prop => prop.id === selectedId) ?? null : null
      const selectedVisible = selectedProp ? visibleIds.has(selectedProp.id) : false
      const links = selectedProp ? graphNodeLinks(chains, selectedProp.id) : { prerequisites: [], dependents: [] }
      const history = selectedProp ? graphNodeHistory(data?.practice, selectedProp.id, scopeId) : []
      const lessonNodeIds = Array.isArray(data?.lesson?.nodes)
        ? data.lesson.nodes.map(node => node?.id).filter(id => typeof id === 'string' && id) : null
      const sourceRows = selectedProp
        ? graphSourceRows(selectedProp, data?.sources, lessons, lessonNodeIds, scopeId) : []
      const linkRow = (id, kind) => {
        const row = scopeProps.find(prop => prop.id === id)
        if (row) {
          return h('button', {
            key: `${kind}-${id}`, type: 'button', className: 'dsl-link', onClick: () => selectNode(id),
          }, `${id} · ${row.text || id}`)
        }
        // Узел может существовать в другом уроке: это не битая ссылка, а узел вне охвата.
        if (propositions.some(prop => prop?.id === id)) {
          return h('span', { key: `${kind}-${id}`, className: 'dsl-badge dsl-badge-idle' },
            `${id} — есть в режиме «Все уроки»`)
        }
        return h('span', { key: `${kind}-${id}`, className: 'dsl-badge dsl-badge-error' }, `нет узла ${id}`)
      }
      const badgeFor = prop => {
        const meta = knowledgeBadge(prop.status)
        return h('span', { className: 'dsl-badge dsl-badge-' + meta.kind }, `${meta.symbol} ${meta.label}`)
      }
      const side = h('aside', {
        className: 'dsl-card dsl-graph-side', 'aria-label': 'Подробности выбранного узла',
      },
      h('p', { className: 'dsl-sr', role: 'status', 'aria-live': 'polite' },
        selectedProp ? `Выбран узел ${selectedProp.id}: ${selectedProp.text || selectedProp.id}` : 'Узел не выбран'),
      h('h3', { className: 'dsl-h2', style: { fontSize: 16 } }, 'Подробности узла'),
      !selectedProp
        ? h('p', { className: 'dsl-muted' }, visible.length === 0
          ? 'Ни один узел не подходит под поиск и фильтр.'
          : 'Выберите узел на схеме или в списке — здесь появятся формулировка, статус, связи, история и следующее действие.')
        : !selectedVisible
          ? [
              h('p', { key: 'hidden', className: 'dsl-muted' }, 'Выбранный узел скрыт фильтром поиска или статуса.'),
              h('button', {
                key: 'show', type: 'button', className: 'dsl-btn',
                onClick: () => { setQuery(''); setStatusFilter('all') },
              }, 'Показать узел'),
            ]
          : [
              h('div', { key: 'head', style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                badgeFor(selectedProp), h('span', { className: 'dsl-muted' }, selectedProp.id)),
              h('h4', { key: 'title', style: { margin: '6px 0 2px', fontSize: 15 } }, selectedProp.text || selectedProp.id),
              h('div', { key: 'reason', className: 'dsl-muted' }, reviewReason(selectedProp, now)),
              h('div', { key: 'next', className: 'dsl-muted' }, `Следующее действие: ${knowledgeNextStep(selectedProp.status)}`),
              h('button', {
                key: 'practice', type: 'button', className: 'dsl-btn dsl-btn-primary',
                style: { marginTop: 8 }, disabled: Boolean(locked),
                onClick: () => onPractice({
                  ...practiceLessonFor(data, lessons, selectedProp.lessonIds),
                  propositionId: selectedProp.id, propositionText: selectedProp.text,
                }),
              }, 'Потренироваться'),
              h('div', { key: 'prereq', className: 'dsl-detail-block' },
                h('h4', {}, 'Предпосылки'),
                links.prerequisites.length > 0
                  ? h('div', { className: 'dsl-detail-links' }, ...links.prerequisites.map(id => linkRow(id, 'pre')))
                  : h('span', { className: 'dsl-muted' }, 'Нет предпосылок в графе.')),
              h('div', { key: 'dependents', className: 'dsl-detail-block' },
                h('h4', {}, 'Зависимые идеи'),
                links.dependents.length > 0
                  ? h('div', { className: 'dsl-detail-links' }, ...links.dependents.map(id => linkRow(id, 'dep')))
                  : h('span', { className: 'dsl-muted' }, 'Пока нет идей, которые опираются на эту.')),
              h('div', { key: 'history', className: 'dsl-detail-block' },
                h('h4', {}, 'История практики'),
                history.length > 0
                  ? history.map((entry, index) => h('div', { key: `h-${index}`, className: 'dsl-attempt' },
                      h('div', {},
                        h('span', { className: entry.solved === true ? 'dsl-ok' : entry.solved === false ? 'dsl-bad' : '' },
                          entry.solved === true ? '✓ верно' : entry.solved === false ? '✕ ошибка' : 'результат неизвестен'),
                        ` · ${formatDashboardDate(entry.at)}`
                        + ` · уверенность: ${formatDashboardConfidence(entry.confidence)}`
                        + (entry.hints > 0 ? ` · подсказок: ${entry.hints}` : '')),
                      entry.problem ? h('div', { className: 'dsl-muted' }, entry.problem) : null))
                  : h('span', { className: 'dsl-muted' }, 'Практики по этой идее в выбранном охвате ещё не было.')),
              h('div', { key: 'sources', className: 'dsl-detail-block' },
                h('h4', {}, 'Источники'),
                sourceRows.length > 0
                  ? sourceRows.map((row, index) => h('div', { key: `s-${index}`, className: 'dsl-muted' },
                      `урок ${row.missingLesson ? `${row.lessonId} (не найден в списке уроков)` : `«${row.topic || row.lessonId}»`}`
                      + (row.node
                        ? ` · узел ${row.node}${row.nodeMissing ? ' (не найден в плане урока)' : ''}`
                        : ' · узел не указан')))
                  : h('span', { className: 'dsl-muted' }, 'Источник не указан.'))
            ])

      const stage = layout ? h('div', {
        className: 'dsl-graph-stage',
        onPointerDown: pointerDown, onPointerMove: pointerMove,
        onPointerUp: pointerEnd, onPointerCancel: pointerEnd,
        onKeyDown: event => {
          if (event.key === 'Escape') { event.stopPropagation(); setSelectedId(null) }
        },
      },
      h('svg', {
        ref: svgRef,
        viewBox: `${-GRAPH_VIEW_PADDING} ${-GRAPH_VIEW_PADDING} ${layout.width + GRAPH_VIEW_PADDING * 2} ${layout.height + GRAPH_VIEW_PADDING * 2}`,
        preserveAspectRatio: 'xMidYMid meet',
        // role=group, не img: у img интерактивные потомки скрываются из дерева доступности.
        role: 'group',
        'aria-label': `Интерактивный граф знаний: ${scopeAll ? 'все уроки' : 'выбранный урок'}`,
        style: { display: 'block', width: '100%', height: '100%', userSelect: 'none', touchAction: 'pan-y' },
      },
      h('defs', {},
        h('marker', {
          id: 'dsl-graph-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5,
          markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse',
        }, h('path', { d: 'M0 0L10 5L0 10z', className: 'dsl-graph-arrow' }))),
      h('g', { transform: `translate(${view.x} ${view.y}) scale(${view.scale})` },
        ...layout.edges.map(edge => h('path', {
          key: `${edge.from}>${edge.to}`,
          d: graphEdgePath(edge),
          className: 'dsl-graph-edge' + (edge.back ? ' dsl-graph-edge-back' : ''),
          markerEnd: 'url(#dsl-graph-arrow)',
        })),
        ...layout.nodes.map(node => {
          const meta = knowledgeBadge(node.status)
          const selected = selectedId === node.id
          return h('g', {
            key: node.id, className: 'dsl-graph-node dsl-graph-node-' + normalizeKnowledgeStatus(node.status),
            role: 'button', tabIndex: 0,
            'aria-label': `${meta.symbol} ${meta.label}: ${node.id} — ${node.text || node.id}`,
            'aria-pressed': selected,
            onClick: () => setSelectedId(node.id),
            onKeyDown: event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                setSelectedId(node.id)
              }
            },
          },
          h('title', {}, `${node.id} · ${node.text || node.id}`),
          h('rect', { x: node.x, y: node.y, width: node.w, height: node.h, rx: 10 }),
          h('text', { className: 'dsl-node-status', x: node.x + 14, y: node.y + 22 }, `${meta.symbol} ${meta.label}`),
          h('text', { className: 'dsl-node-id', x: node.x + node.w - 14, y: node.y + 22, textAnchor: 'end' }, node.id),
          ...node.lines.map((line, index) => h('text', {
            key: index, className: 'dsl-node-text', x: node.x + 14,
            y: node.y + 56 + index * GRAPH_LINE_HEIGHT,
          }, line)))
        })))) : null

      const list = h('div', { className: 'dsl-list' }, ...visible.map(prop => {
        const meta = knowledgeBadge(prop.status)
        return h('div', { key: prop.id, className: 'dsl-card dsl-graph-list-row' },
          h('span', { className: 'dsl-badge dsl-badge-' + meta.kind }, `${meta.symbol} ${meta.label}`),
          h('div', { className: 'dsl-item-copy' }, h('strong', {}, prop.id), ' · ', prop.text || prop.id),
          h('button', {
            type: 'button', className: 'dsl-btn', 'aria-pressed': selectedId === prop.id,
            'aria-label': `Выбрать узел ${prop.id}: ${prop.text || prop.id}`,
            onClick: () => setSelectedId(prop.id),
          }, 'Выбрать'))
      }))
      const noMatches = visible.length === 0
      const main = noMatches
        ? h('div', { className: 'dsl-card dsl-empty' },
            h('h2', { className: 'dsl-h2' }, 'Ничего не найдено'),
            h('p', {}, 'Измените поисковый запрос или сбросьте фильтр статуса. Граф и список показывают один и тот же набор узлов.'),
            h('button', {
              type: 'button', className: 'dsl-btn',
              onClick: () => { setQuery(''); setStatusFilter('all') },
            }, 'Сбросить фильтры'))
        : effectiveMode === 'list' ? list : stage
      return h('section', {
        className: 'dsl-section', 'aria-label': 'Граф знаний',
        onKeyDown: event => { if (event.key === 'Escape') setSelectedId(null) },
      },
      h('div', { className: 'dsl-section-head' },
        h('div', {},
          h('h2', { className: 'dsl-h2' }, 'Граф знаний'),
          h('p', { className: 'dsl-goal' },
            `${scopeAll ? 'Все уроки папки' : `Урок «${data?.lesson?.topic || data?.lesson?.id}»`}. `
            + 'Узлы — утверждения; стрелка идёт от предпосылки к выводу. Статус опирается на практику и срок повторения, а не на факт наличия в графе.'))),
      warningParts.length > 0
        ? h('div', { className: 'dsl-warning', role: 'status' },
            h('strong', {}, 'Проверьте связи: '), warningParts.join('; '), '. Узлы показаны без потерянных рёбер.')
        : null,
      h('div', { className: 'dsl-graph-toolbar' },
        h('label', { className: 'dsl-field' }, 'Статус',
          h('select', {
            value: statusFilter, 'aria-label': 'Фильтр графа по статусу',
            onChange: event => setStatusFilter(event.target.value),
          },
          h('option', { value: 'all' }, 'Все статусы'),
          ...Object.entries(KNOWLEDGE_STATUSES).map(([value, meta]) => h('option', { key: value, value },
            `${meta.symbol} ${meta.label}`)))),
        h('label', { className: 'dsl-field', style: { flex: '1 1 220px' } }, 'Поиск по тексту и id',
          h('input', {
            type: 'search', value: query, placeholder: 'например, переобучение или p2',
            'aria-label': 'Поиск по графу',
            onChange: event => setQuery(event.target.value),
          })),
        h('div', { className: 'dsl-field', style: { minWidth: 0 } },
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            // Масштаб и «К общему виду» имеют смысл только у схемы (в списке/пустом результате их нет).
            layout && !noMatches ? [
              h('button', {
                key: 'zin', type: 'button', className: 'dsl-btn', 'aria-label': 'Увеличить граф', onClick: () => zoomBy(1.2),
              }, '＋'),
              h('button', {
                key: 'zout', type: 'button', className: 'dsl-btn', 'aria-label': 'Уменьшить граф', onClick: () => zoomBy(1 / 1.2),
              }, '−'),
              h('button', {
                key: 'fit', type: 'button', className: 'dsl-btn', onClick: () => setView(resetGraphView()),
              }, 'К общему виду'),
            ] : null,
            h('button', {
              key: 'mode', type: 'button', className: 'dsl-btn',
              onClick: () => setMode(effectiveMode === 'list' ? 'schema' : 'list'),
            }, effectiveMode === 'list' ? 'Показать схемой' : 'Показать списком'))),
        layout && !noMatches ? h('div', { className: 'dsl-muted', style: { paddingBottom: 8 } }, `${Math.round(view.scale * 100)}%`) : null),
      h('div', { className: 'dsl-graph-legend', role: 'group', 'aria-label': 'Условные обозначения' },
        ...Object.keys(KNOWLEDGE_STATUSES).map(status => {
          const meta = KNOWLEDGE_STATUSES[status]
          return h('span', { key: status, className: 'dsl-badge dsl-badge-' + meta.kind }, `${meta.symbol} ${meta.label}`)
        }),
        h('span', { className: 'dsl-muted' },
          `Показано ${visible.length} из ${scopeNodeCount} · компонентов: ${scopeLayout.components}`)),
      layout && !noMatches
        ? h('p', { className: 'dsl-muted', style: { margin: 0 } },
            'Схема: Ctrl+колесо — масштаб, перетаскивание — сдвиг, узлы доступны с клавиатуры (Enter/Space, Esc снимает выбор).')
        : null,
      h('div', { className: 'dsl-graph-layout' },
        h('div', { style: { minWidth: 0 } }, main),
        side))
    }

    // ---------- O1: вкладка «Прогресс» ----------
    function ProgressSection({ data, period, now, lessonId, lessons }) {
      const [selectedDay, setSelectedDay] = React.useState(null)
      const [selectedBucket, setSelectedBucket] = React.useState(null)
      const scopeId = progressScopeLessonId(data, lessonId)
      React.useEffect(() => { setSelectedDay(null) }, [period, scopeId])
      React.useEffect(() => { setSelectedBucket(null) }, [scopeId])
      const rows = progressPracticeRows(data, { lessonId: scopeId, period, now })
      const allRows = progressPracticeRows(data, { lessonId: scopeId, period: 'all', now })
      const series = progressDaySeries(rows, { period, now })
      const statuses = progressStatusSeries(data, { lessonId: scopeId })
      const queue = progressQueueSeries(data, { lessonId: scopeId, now })
      const scopeAll = scopeId === null
      const scopeLesson = (Array.isArray(lessons) ? lessons : []).find(item => item?.id === scopeId)
      const scopeText = scopeAll ? 'все уроки папки' : `урок «${scopeLesson?.topic || scopeId}»`
      const successes = rows.filter(row => row.solved === true).length
      const errors = rows.filter(row => row.solved === false).length
      const rate = rows.length > 0 ? successes / rows.length : null
      const hasPractice = rows.length > 0
      const dayCaption = progressDayCaption(series, selectedDay)
      const queueCaption = progressQueueCaption(queue, selectedBucket)
      const announce = [dayCaption?.text, queueCaption?.text].filter(Boolean).join(' ')
      const emptyPractice = allRows.length > 0
        ? 'За выбранный период оценённых практик нет — измените период, чтобы увидеть историю.'
        : 'Нет оценённых практик — график появится после первой проверки в чате. Шаги плана и диагностика без времени в графики не входят.'
      const pickDay = key => setSelectedDay(current => (current === key ? null : key))
      const dayKeyDown = (key, event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        pickDay(key)
      }
      // Геометрия SVG-графиков (viewBox 720×220, без внешних библиотек).
      const chartW = 720
      const chartH = 220
      const plot = (left, right, top, bottom) => ({
        x0: left, x1: chartW - right, y0: top, y1: chartH - bottom,
      })
      const xFor = (key, area) => {
        const from = Date.parse(series.from)
        const to = Date.parse(series.to)
        const span = Math.max(1, to - from)
        const date = progressDayFromKey(key)
        const ratio = date ? (date.getTime() - from) / span : 0
        return area.x0 + Math.min(1, Math.max(0, ratio)) * (area.x1 - area.x0)
      }
      const axisDate = value => formatDashboardDate(value, { time: false, year: series.period === 'all' })
      const dateTicks = (area, from, to) => [0, 0.5, 1].map(t => {
        const value = new Date(from + (to - from) * t)
        const anchor = t === 0 ? 'start' : t === 1 ? 'end' : 'middle'
        return h('text', {
          key: 'tick-' + t, className: 'dsl-chart-axis', x: area.x0 + (area.x1 - area.x0) * t,
          y: chartH - 16, textAnchor: anchor,
        }, axisDate(value))
      })
      const gridLines = (area, maxValue, format) => [0, 0.5, 1].map(t => {
        const y = area.y1 - (area.y1 - area.y0) * t
        return h('g', { key: 'grid-' + t, 'aria-hidden': 'true' },
          h('line', { className: 'dsl-chart-gridline', x1: area.x0, x2: area.x1, y1: y, y2: y }),
          h('text', { className: 'dsl-chart-axis', x: area.x0 - 8, y: y + 4, textAnchor: 'end' },
            format(maxValue * t)))
      })
      const dayText = selectedDay
        ? h('div', { className: 'dsl-chart-caption' }, dayCaption.text)
        : h('div', { className: 'dsl-chart-caption' },
            'Выберите столбец или точку (клик либо Enter/Space), чтобы увидеть дату и фактические значения.')
      const attemptsChart = () => {
        if (series.days.length === 0) return h('div', { className: 'dsl-inline-empty' }, emptyPractice)
        const area = plot(44, 16, 18, 42)
        const maxAttempts = Math.max(1, ...series.days.map(day => day.attempts))
        const barWidth = Math.max(5, Math.min(24, (area.x1 - area.x0) / Math.max(series.days.length, 6) * 0.72))
        const bars = series.days.map(day => {
          const x = xFor(day.key, area)
          const height = (area.y1 - area.y0) * (day.attempts / maxAttempts)
          const y = area.y1 - height
          const active = selectedDay === day.key
          const label = `${day.label}: ${day.attempts} ${pluralRu(day.attempts, 'попытка', 'попытки', 'попыток')}, успешно ${day.successes}, ошибок ${day.errors}`
          return h('g', {
            key: day.key, className: 'dsl-chart-point', role: 'button', tabIndex: 0,
            'aria-label': label, 'aria-pressed': active,
            onClick: () => pickDay(day.key), onKeyDown: event => dayKeyDown(day.key, event),
          },
          h('rect', {
            className: 'dsl-chart-bar' + (active ? ' is-selected' : ''),
            x: x - barWidth / 2, y, width: barWidth, height: Math.max(1, height), rx: 2,
          }), h('title', {}, label))
        })
        return h('div', {},
          h('svg', {
            className: 'dsl-chart-svg', viewBox: `0 0 ${chartW} ${chartH}`,
            role: 'group', 'aria-label': 'Количество попыток практики по дням',
          }, ...gridLines(area, maxAttempts, value => String(Math.round(value))),
          ...dateTicks(area, Date.parse(series.from), Date.parse(series.to)), ...bars),
          dayText)
      }
      const rateChart = () => {
        if (series.days.length === 0) return h('div', { className: 'dsl-inline-empty' }, emptyPractice)
        const area = plot(44, 20, 24, 42)
        const yOf = value => area.y1 - (area.y1 - area.y0) * (typeof value === 'number' ? value : 0)
        const points = series.days.map(day => ({ ...day, x: xFor(day.key, area), y: yOf(day.rate) }))
        const lines = progressRateSegments(points)
          .filter(segment => segment.length > 1)
          .map((segment, index) => h('polyline', {
            key: 'line-' + index, className: 'dsl-chart-line',
            points: segment.map(point => `${point.x},${point.y}`).join(' '),
          }))
        const dots = points.map(point => {
          const active = selectedDay === point.key
          const label = `${point.label}: ${formatDashboardPercent(point.rate)} успешных, ${point.attempts} ${pluralRu(point.attempts, 'попытка', 'попытки', 'попыток')}, успешно ${point.successes}, ошибок ${point.errors}`
          return h('circle', {
            key: point.key, className: 'dsl-chart-dot' + (active ? ' is-selected' : ''),
            cx: point.x, cy: point.y, r: 6, role: 'button', tabIndex: 0,
            'aria-label': label, 'aria-pressed': active,
            onClick: () => pickDay(point.key), onKeyDown: event => dayKeyDown(point.key, event),
          }, h('title', {}, label))
        })
        const labels = points.map((point, index) => h('text', {
          key: 'n-' + point.key, className: 'dsl-chart-point-label', x: point.x,
          y: Math.max(area.y0 - 6, point.y - (index % 2 ? 11 : 18)), textAnchor: 'middle',
        }, `n=${point.attempts}`))
        return h('div', {},
          h('svg', {
            className: 'dsl-chart-svg', viewBox: `0 0 ${chartW} ${chartH}`,
            role: 'group', 'aria-label': 'Доля успешных проверок по дням с числом попыток',
          }, ...gridLines(area, 1, value => `${Math.round(value * 100)}%`),
          ...dateTicks(area, Date.parse(series.from), Date.parse(series.to)), ...lines, ...dots, ...labels),
          dayText)
      }
      const statusChart = () => {
        if (statuses.total === 0) {
          return h('div', { className: 'dsl-inline-empty' }, scopeAll
            ? 'В графе папки пока нет утверждений — распределение появится после сохранения уроков.'
            : 'Урок ещё не в графе — распределение появится после итогового пересказа и сохранения.')
        }
        return h('div', { className: 'dsl-hbars', role: 'list', 'aria-label': 'Текущее распределение статусов идей' },
          ...statuses.rows.map(row => h('div', { key: row.id, role: 'listitem', className: 'dsl-hbar-row' },
            h('span', { className: 'dsl-hbar-label' }, `${row.symbol} ${row.label}`),
            h('span', { className: 'dsl-hbar-track', 'aria-hidden': 'true' },
              h('span', {
                className: 'dsl-hbar-fill dsl-hbar-' + row.kind,
                style: { width: `${row.share === null ? 0 : Math.round(row.share * 100)}%` },
              })),
            h('span', { className: 'dsl-hbar-value' },
              `${row.count} из ${statuses.total} · ${row.share === null ? '—' : Math.round(row.share * 100) + '%'}`))))
      }
      const queueChart = () => {
        if (queue.empty) {
          return h('div', { className: 'dsl-inline-empty' }, progressQueueEmptyText(statuses, queue))
        }
        return h('div', {},
          h('div', { className: 'dsl-hbars' },
            ...queue.buckets.map(bucket => {
              const active = selectedBucket === bucket.id
              const share = Math.round(bucket.count / queue.maxCount * 100)
              return h('button', {
                key: bucket.id, type: 'button', className: 'dsl-hbar-row dsl-hbar-btn',
                'aria-pressed': active,
                onClick: () => setSelectedBucket(current => (current === bucket.id ? null : bucket.id)),
              },
              h('span', { className: 'dsl-hbar-label' }, bucket.label),
              h('span', { className: 'dsl-hbar-track', 'aria-hidden': 'true' },
                h('span', { className: 'dsl-hbar-fill dsl-hbar-' + bucket.kind, style: { width: `${share}%` } })),
              h('span', { className: 'dsl-hbar-value' }, String(bucket.count)))
            })),
          h('div', { className: 'dsl-chart-caption' },
            selectedBucket
              ? queueCaption.text
              : 'Выберите интервал (клик либо Enter/Space), чтобы увидеть идеи и сроки.'))
      }
      const card = (key, title, hint, body) => h('article', { key, className: 'dsl-card dsl-chart-card' },
        h('h3', { className: 'dsl-chart-title' }, title),
        h('div', { className: 'dsl-chart-hint' }, hint),
        body)
      return h('section', { className: 'dsl-progress-section', 'aria-label': 'Прогресс' },
        h('div', { className: 'dsl-section-head' },
          h('div', {},
            h('h2', { className: 'dsl-h2' }, 'Прогресс'),
            h('p', { className: 'dsl-goal' },
              `Графики построены по реальным записям практики. Период: ${dashboardPeriodLabel(period)}. Охват: ${scopeText}. ` +
              'Попытки — оценённые практики; доля успешных — доля успешно решённых практик с числом попыток. '
              + 'Диагностика и проверки без времени в графики не входят.'))),
        h('div', { className: 'dsl-card dsl-progress-summary' },
          h('span', {}, 'Попыток: ', h('strong', {}, hasPractice ? String(rows.length) : '—')),
          h('span', {}, 'Успешных: ', h('strong', {}, hasPractice ? String(successes) : '—')),
          h('span', {}, 'Ошибок: ', h('strong', {}, hasPractice ? String(errors) : '—')),
          h('span', {}, 'Доля успешных: ', h('strong', {}, formatDashboardPercent(rate))),
          h('span', { className: 'dsl-muted' },
            `${hasPractice ? '' : 'За выбранный период оценённых практик нет. '}Текущие статусы и очередь повторений — не история, период на них не влияет.`)),
        h('div', { className: 'dsl-chart-grid' },
          card('attempts', 'Попытки по времени',
            'Столбец — число оценённых практик за день. Выберите столбец кликом или клавиатурой (Enter/Space).',
            attemptsChart()),
          card('rate', 'Доля успешных проверок',
            'Точка — доля успешных практик за день; подпись n — число попыток в этот день. Линия рвётся там, где дней с практикой нет.',
            rateChart()),
          card('status', 'Текущие статусы идей',
            'Текущее состояние, не история: статусы считаются по практике и сроку повторения.',
            statusChart()),
          card('queue', 'Очередь повторений по срокам',
            'Только проверенные идеи; сроки — из практики. «Ещё не проверено» и «срок не назначен» показаны отдельно и в сроки не входят.',
            queueChart()),
          statuses.total > 0
            ? h('div', { key: 'queue-note', className: 'dsl-muted', style: { gridColumn: '1 / -1' } },
                `Ещё не проверено: ${queue.counts.unchecked} · срок не назначен: ${queue.counts.unscheduled}.`)
            : null),
        h('div', { className: 'dsl-card' },
          h('strong', {}, 'Ограничение данных. '),
          h('span', { className: 'dsl-muted' },
            'До 0.4.0 время и результат каждого learn_check/learn_probe не сохранялись; графики не восстанавливают прошлое '
            + 'и показывают только реальные записи практики. Журнал событий проверок не входит в 0.4.0.')),
        h('div', { className: 'dsl-sr', role: 'status', 'aria-live': 'polite' }, announce))
    }

    function Dashboard(props) {
      const appCtx = props && props.appCtx ? props.appCtx : null
      const initial = React.useRef(null)
      if (initial.current === null) initial.current = readDashboardPrefs()
      const [tab, setTab] = React.useState(initial.current.tab)
      const [period, setPeriod] = React.useState(initial.current.period)
      const [cwd, setCwd] = React.useState('')
      const [lessonId, setLessonId] = React.useState('')
      const [workspaces, setWorkspaces] = React.useState([])
      const [data, setData] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [error, setError] = React.useState('')
      const [tick, setTick] = React.useState(0)
      const [updatedAt, setUpdatedAt] = React.useState(null)
      const [expanded, setExpanded] = React.useState(undefined)
      const preferredLesson = React.useRef('')
      const prefsRef = React.useRef(initial.current)
      const tabRefs = React.useRef({})
      const focusTab = id => {
        const node = tabRefs.current[id]
        if (node && typeof node.focus === 'function') node.focus()
      }
      const lastScope = React.useRef('')
      const [practice, setPractice] = React.useState(null)
      const [graphTarget, setGraphTarget] = React.useState(null)
      const practiceSeq = React.useRef(0)
      const practiceSessionId = typeof data?.workspace?.sessionId === 'string' ? data.workspace.sessionId : ''
      const [reminders, setReminders] = React.useState(null)
      const [remindersLoading, setRemindersLoading] = React.useState(false)
      const [remindersError, setRemindersError] = React.useState('')
      const [remindersBusy, setRemindersBusy] = React.useState(false)
      const [remindersNotice, setRemindersNotice] = React.useState('')
      const remindersSeq = React.useRef(0)

      React.useEffect(() => {
        const current = readDashboardPrefs()
        const lessons = { ...current.lessons }
        if (cwd && lessonId) lessons[cwd] = lessonId
        const next = { cwd: cwd || current.cwd, lessons, tab, period }
        writeDashboardPrefs(next)
        prefsRef.current = next
      }, [cwd, lessonId, period, tab])

      React.useEffect(() => {
        const abort = new AbortController()
        if (!cwd) setLoading(true)
        setError('')
        ;(async () => {
          try {
            const response = await fetch('/plugins/dsh-learning/dashboard', { signal: abort.signal })
            let body = null
            try { body = await response.json() } catch { /* покажем ошибку ниже */ }
            if (abort.signal.aborted) return
            if (!response.ok) throw new Error(body?.error || 'Не удалось загрузить список папок')
            if (!body || typeof body !== 'object') throw new Error('Сервер вернул некорректный ответ')
            const list = Array.isArray(body.workspaces) ? body.workspaces : []
            setWorkspaces(list)
            if (cwd && list.some(item => item?.cwd === cwd)) return
            const chosen = resolveDashboardWorkspace(list, prefsRef.current.cwd)
            if (!chosen) {
              setCwd('')
              setData(null)
              setLoading(false)
              return
            }
            preferredLesson.current = prefsRef.current.lessons?.[chosen.cwd] ?? ''
            if (chosen.cwd !== cwd) setData(null)
            setLessonId('')
            setCwd(chosen.cwd)
          } catch (failure) {
            if (abort.signal.aborted || failure?.name === 'AbortError') return
            if (cwd) return
            setError('Не удалось загрузить список рабочих папок. Попробуйте обновить.')
            setLoading(false)
          }
        })()
        return () => abort.abort()
      }, [tick, cwd])

      React.useEffect(() => {
        if (!cwd) {
          setData(null)
          return
        }
        const scope = [cwd, lessonId, period].join('\n')
        const sameScope = lastScope.current === scope
        lastScope.current = scope
        if (!sameScope) setData(null)
        const abort = new AbortController()
        setLoading(true)
        setError('')
        ;(async () => {
          try {
            const params = new URLSearchParams({ cwd, period })
            if (lessonId) params.set('lesson', lessonId)
            const response = await fetch('/plugins/dsh-learning/dashboard?' + params.toString(), { signal: abort.signal })
            let body = null
            try { body = await response.json() } catch { /* покажем ошибку ниже */ }
            if (abort.signal.aborted) return
            if (!response.ok) {
              if (body?.code === 'lesson' && lessonId) {
                preferredLesson.current = ''
                setData(null)
                setLessonId('')
                return
              }
              setError(body?.error || 'Не удалось загрузить данные обучения')
              setData(null)
              setLoading(false)
              return
            }
            if (!body || typeof body !== 'object') throw new Error('Сервер вернул некорректный ответ')
            setData(body)
            setUpdatedAt(new Date())
            setLoading(false)
            if (!lessonId && preferredLesson.current) {
              const preferred = preferredLesson.current
              if (preferred === 'all' && isPseudoAllLesson(body.lessons, 'all')) {
                if (body.summary?.scope !== 'all') setLessonId('all')
              } else {
                const chosen = resolveDashboardLesson(body.lessons, preferred,
                  body.activeLessonId ?? body.lesson?.id)
                if (chosen && chosen.id === preferred && chosen.id !== body.lesson?.id) {
                  setLessonId(chosen.id)
                }
              }
            }
          } catch (failure) {
            if (abort.signal.aborted || failure?.name === 'AbortError') return
            setError('Не удалось загрузить данные обучения. Проверьте соединение и попробуйте ещё раз.')
            setData(null)
            setLoading(false)
          }
        })()
        return () => abort.abort()
      }, [cwd, lessonId, period, tick])

      React.useEffect(() => {
        remindersSeq.current += 1
        setReminders(null)
        setRemindersError('')
        setRemindersNotice('')
        setRemindersBusy(false)
        setRemindersLoading(false)
      }, [cwd])

      React.useEffect(() => {
        if (!cwd) return
        const abort = new AbortController()
        setRemindersLoading(true)
        ;(async () => {
          try {
            const query = new URLSearchParams({ cwd })
            const response = await fetch('/plugins/dsh-learning/reminders?' + query.toString(), { signal: abort.signal })
            let body = null
            try { body = await response.json() } catch { /* покажем ошибку ниже */ }
            if (abort.signal.aborted) return
            if (!response.ok) throw new Error(body?.error || 'Не удалось загрузить настройки напоминаний')
            setReminders(body && typeof body === 'object' ? body : null)
            setRemindersError('')
          } catch (failure) {
            if (abort.signal.aborted || failure?.name === 'AbortError') return
            setReminders(null)
            setRemindersError(failure?.message || 'Не удалось загрузить настройки напоминаний')
          } finally {
            if (!abort.signal.aborted) setRemindersLoading(false)
          }
        })()
        return () => abort.abort()
      }, [cwd, tick])

      React.useEffect(() => {
        if (!liveUpdates || !cwd) return
        return liveUpdates.subscribeWorkspace(cwd, () => setTick(n => n + 1))
      }, [cwd])

      React.useEffect(() => {
        setExpanded(undefined)
      }, [data?.lesson?.id])

      React.useEffect(() => {
        practiceSeq.current += 1
        setPractice(null)
      }, [cwd, lessonId, practiceSessionId])

      const changeWorkspace = value => {
        if (value === cwd) return
        remindersSeq.current += 1
        setReminders(null)
        setRemindersError('')
        setRemindersNotice('')
        setRemindersBusy(false)
        setRemindersLoading(false)
        preferredLesson.current = prefsRef.current.lessons?.[value] ?? ''
        setLessonId('')
        setCwd(value)
        setData(null)
        setError('')
        setLoading(true)
      }
      const changeLesson = value => {
        // Тот же урок не запускает эффект загрузки: без guard экран остался бы в «Загрузка…».
        const next = dashboardSelectionUpdate({ lessonId, period }, { lessonId: value })
        if (!next.changed) return
        preferredLesson.current = ''
        setLessonId(next.lessonId)
        setData(null)
        setError('')
        setLoading(true)
      }
      const changePeriod = value => {
        const next = dashboardSelectionUpdate({ lessonId, period }, { period: value })
        if (!next.changed) return
        setPeriod(next.period)
        setData(null)
        setError('')
        setLoading(true)
      }
      const refresh = () => setTick(n => n + 1)
      const updatePractice = (id, patch) => {
        setPractice(current => (current && current.id === id ? { ...current, ...patch } : current))
      }
      const clearPractice = id => {
        setPractice(current => (current && current.id === id ? null : current))
      }
      const runPractice = async target => {
        // Повторный клик не создаёт шторм: пока запрос отправляется или уже отправлен,
        // новый не готовится. Скрыть статус — значит разрешить новую отправку.
        if (practice && (practice.status === 'sending' || practice.status === 'sent')) return
        const text = buildPracticeRequest(target)
        if (!text) {
          setPractice({
            id: ++practiceSeq.current, status: 'fallback', text: '',
            message: 'Не удалось подготовить запрос практики: не выбран урок или идея.',
          })
          return
        }
        if (!practiceSessionId) {
          setPractice({
            id: ++practiceSeq.current, status: 'fallback', text,
            message: 'Нет открытой сессии для этой рабочей папки. Откройте сессию и повторите.',
          })
          return
        }
        const id = ++practiceSeq.current
        setPractice({
          id, status: 'sending', text, sessionId: practiceSessionId, opened: false,
          message: 'Отправляем запрос в сессию…',
        })
        try {
          await sendPracticeRequest(appCtx, practiceSessionId, text)
          // Пока шёл запрос, пользователь мог сменить папку/урок/сессию: не открываем старую.
          if (practiceSeq.current !== id) return
          const opened = openPracticeSession(appCtx, practiceSessionId)
          updatePractice(id, {
            status: 'sent', opened,
            message: opened
              ? 'Запрос отправлен в сессию. Ответьте на вопрос репетитора в открывшейся сессии.'
              : 'Запрос отправлен в сессию. Откройте сессию этой папки, чтобы продолжить.',
          })
          liveUpdates?.refresh()
        } catch (failure) {
          if (practiceSeq.current !== id) return
          updatePractice(id, { status: 'fallback', message: practiceFailureNotice(failure) })
        }
      }
      const copyPractice = async current => {
        const copied = await copyPracticeText(current.text)
        updatePractice(current.id, {
          message: copied
            ? 'Текст запроса скопирован — вставьте его в поле сообщения сессии.'
            : 'Не удалось скопировать автоматически: выделите текст запроса ниже и скопируйте вручную.',
        })
      }
      const openPractice = current => {
        const opened = openPracticeSession(appCtx, current.sessionId || practiceSessionId)
        updatePractice(current.id, {
          opened,
          message: opened ? 'Открываю сессию…' : 'Не удалось открыть сессию. Откройте её вручную в Harness.',
        })
      }

      const runReminders = async (action, values) => {
        if (remindersBusy) return
        const body = buildReminderRequest(action, { cwd, ...(values || {}) })
        if (!body) {
          setRemindersError('Проверьте время (ЧЧ:ММ) и часовой пояс: укажите IANA-зону, например Europe/Moscow.')
          return
        }
        const seq = ++remindersSeq.current
        setRemindersBusy(true)
        setRemindersError('')
        setRemindersNotice('')
        try {
          const response = await fetch('/plugins/dsh-learning/reminders', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          let payload = null
          try { payload = await response.json() } catch { /* покажем ошибку ниже */ }
          if (seq !== remindersSeq.current) return
          if (!response.ok) {
            setRemindersError(payload?.error || 'Не удалось сохранить настройки напоминания')
            return
          }
          if (!payload || typeof payload !== 'object') {
            setRemindersError('Сервер вернул некорректный ответ о напоминании')
            return
          }
          setReminders(payload)
          setRemindersNotice(action === 'disable' ? 'Напоминание выключено.'
            : action === 'enable' ? 'Напоминание включено.' : 'Настройки напоминания сохранены.')
        } catch {
          if (seq === remindersSeq.current) {
            setRemindersError('Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.')
          }
        } finally {
          if (seq === remindersSeq.current) setRemindersBusy(false)
        }
      }

      const overview = data ? dashboardSummary(data) : null
      const lessons = Array.isArray(data?.lessons) ? data.lessons : []
      const currentLessonId = lessonId || data?.lesson?.id || ''
      const dataNow = dashboardNow(data?.now)
      const practiceLocked = Boolean(practice && (practice.status === 'sending' || practice.status === 'sent'))
      const action = data ? nextDashboardAction(data) : null
      const label = (kind, text) => h('span', { className: 'dsl-badge dsl-badge-' + kind }, text)
      const stepBadge = node => {
        const status = planStepStatus(node)
        return label(status.kind, `${status.symbol} ${status.label}`)
      }
      const stat = (key, title, value, note, extra) => h('article', { key, className: 'dsl-card' },
        h('div', { className: 'dsl-stat-label' }, title),
        h('div', { className: 'dsl-stat-value' }, value),
        note ? h('div', { className: 'dsl-stat-note' }, note) : null,
        extra || null)

      const header = h('header', { className: 'dsl-head' },
        h('div', { className: 'dsl-title-row' },
          h('span', { className: 'dsl-eyebrow' },
            workspaces.find(item => item?.cwd === cwd)?.label || 'Рабочая папка'),
          h('h1', { className: 'dsl-title' }, 'Обучение')),
        h('div', { className: 'dsl-controls' },
          h('label', { className: 'dsl-field' }, 'Рабочая папка',
            h('select', {
              value: cwd, 'aria-label': 'Рабочая папка',
              onChange: event => changeWorkspace(event.target.value),
            }, ...(workspaces.length
              ? workspaces.map(item => h('option', { key: item.cwd, value: item.cwd, title: item.cwd }, item.label || item.cwd))
              : [h('option', { key: 'none', value: '' }, 'Нет открытых папок')]))),
          h('label', { className: 'dsl-field' }, 'Урок',
            h('select', {
              value: currentLessonId, 'aria-label': 'Урок', disabled: lessons.length === 0,
              onChange: event => changeLesson(event.target.value),
            }, ...(lessons.length
              ? [
                  ...(isPseudoAllLesson(lessons, 'all')
                    ? [h('option', { key: 'all-scope', value: 'all' }, 'Все уроки')]
                    : []),
                  ...lessons.map(item => h('option', { key: item.id, value: item.id },
                    `${item.topic || 'Без темы'}${item.saved ? ' · сохранён' : item.approved ? ' · в работе' : ' · план не согласован'}`)),
                ]
              : [h('option', { key: 'none', value: '' }, 'Нет уроков')]))),
          h('label', { className: 'dsl-field' }, 'Период',
            h('select', {
              value: period, 'aria-label': 'Период показателей',
              onChange: event => changePeriod(event.target.value),
            }, ...DASHBOARD_PERIODS.map(item => h('option', { key: item.value, value: item.value }, item.label)))),
          h('div', { className: 'dsl-field', style: { minWidth: 0 } },
            h('span', { className: 'dsl-status', role: 'status', 'aria-live': 'polite' },
              loading ? 'Обновление…' : error ? 'Данные не загружены'
                : data ? `Обновлено ${formatDashboardDate(updatedAt)}` : 'Нет данных'),
            h('button', {
              type: 'button', className: 'dsl-btn', disabled: loading, onClick: refresh,
            }, 'Обновить'))))

      const summarySkeleton = loading && !data
        ? h('section', { className: 'dsl-summary', 'aria-hidden': 'true' },
            ...Array.from({ length: DASHBOARD_SUMMARY_CARDS }, (_, index) => h('div', {
              key: index, className: 'dsl-card dsl-skeleton dsl-skeleton-stat',
            })))
        : null
      let summaryBlock = null
      if (overview) {
        if (!overview.hasLesson) {
          summaryBlock = h('section', { className: 'dsl-card dsl-empty', 'aria-label': 'Сводка обучения' },
            h('h2', { className: 'dsl-h2' }, 'В этой папке пока нет уроков'),
            h('p', {}, 'Попросите репетитора в чате с пресетом Learning начать урок: после диагностики здесь появятся шаги, повторения и прогресс.'),
            h('p', { className: 'dsl-muted' }, 'Данные появятся автоматически после первого learn_start.'))
        } else {
          const scopeText = overview.scope === 'all' ? 'по всей папке' : 'по выбранному уроку'
          summaryBlock = h('section', { className: 'dsl-summary', 'aria-label': 'Краткая сводка обучения' },
            stat('nodes', 'Пройдено идей урока',
              overview.nodesTotal > 0
                ? [String(overview.nodesDone), h('small', { key: 'total' }, ` / ${overview.nodesTotal}`)]
                : '—',
              overview.nodesTotal > 0 ? 'шаги плана урока'
                : overview.scope === 'all' ? 'выберите урок, чтобы увидеть шаги плана' : 'План урока ещё не сформирован',
              overview.nodesTotal > 0
                ? h('div', {
                    className: 'dsl-bar', role: 'progressbar', 'aria-valuemin': 0,
                    'aria-valuemax': overview.nodesTotal, 'aria-valuenow': overview.nodesDone,
                    'aria-label': 'Пройдено шагов урока',
                  }, h('span', { style: { width: `${overview.progressPercent ?? 0}%` } }))
                : null),
            stat('review', 'Идей к повторению', String(overview.reviewCount),
              `только проверенные с наступившим сроком · ${scopeText}`
              + (overview.propositionCount === 0 ? ' · урок ещё не в графе' : '')),
            stat('attempts', `Попыток ${overview.scopeLabel}`,
              overview.hasPractice ? String(overview.attempts) : '—',
              overview.hasPractice ? `результаты практики · ${scopeText}` : 'нет истории за период'),
            stat('errors', `Ошибок ${overview.scopeLabel}`,
              overview.hasPractice ? String(overview.errors) : '—',
              overview.hasPractice
                ? `${overview.successRate === null ? '' : formatDashboardPercent(overview.successRate) + ' успешных · '}из ${overview.attempts} ${pluralRu(overview.attempts, 'попытки', 'попыток', 'попыток')}`
                : 'пока нет данных'))
        }
      }

      const nextBlock = action ? h('section', {
        className: 'dsl-card dsl-next', 'aria-label': 'Ближайшее рекомендуемое действие',
      },
      h('div', {},
        h('div', { className: 'dsl-next-label' }, 'Ближайшее действие'),
        h('div', { className: 'dsl-next-text' }, action.label)),
      h('button', {
        type: 'button', className: 'dsl-btn dsl-btn-primary',
        disabled: Boolean(action.practice && practiceLocked),
        onClick: () => {
          if (action.practice && data?.lesson) {
            runPractice({ lessonId: data.lesson.id, lessonTopic: data.lesson.topic })
          } else if (action.practice && action.allLessons) {
            runPractice({ allLessons: true })
          } else {
            setTab(action.tab)
            focusTab(action.tab)
          }
        },
      }, action.button)) : null

      let practiceBlock = null
      if (practice) {
        const fallback = practice.status === 'fallback'
        const canOpen = practiceCapability(appCtx).canOpen
        practiceBlock = h('section', {
          className: 'dsl-card', 'aria-label': 'Практика со страницы',
          role: fallback ? 'alert' : 'status', 'aria-live': fallback ? undefined : 'polite',
        },
        h('div', { className: 'dsl-next-label' }, 'Практика'),
        h('p', { style: { margin: '4px 0 0' } }, practice.message),
        fallback ? [
          practice.text ? h('textarea', {
            key: 'text', readOnly: true, rows: 4, value: practice.text,
            'aria-label': 'Готовый текст запроса для практики',
            style: {
              width: '100%', boxSizing: 'border-box', marginTop: 8, font: 'inherit', fontSize: 13,
              color: 'var(--dsw-alias-label-primary, inherit)', background: 'var(--dsw-alias-bg-layer-2, transparent)',
              border: '1px solid var(--dsw-alias-border-l2, #cbd3de)', borderRadius: 8, padding: 8,
            },
          }) : null,
          h('div', { key: 'actions', style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 } },
            practice.text ? h('button', {
              key: 'copy', type: 'button', className: 'dsl-btn', onClick: () => copyPractice(practice),
            }, 'Скопировать текст') : null,
            practiceSessionId && canOpen ? h('button', {
              key: 'open', type: 'button', className: 'dsl-btn', onClick: () => openPractice(practice),
            }, 'Открыть сессию') : null,
            h('button', {
              key: 'hide', type: 'button', className: 'dsl-btn', onClick: () => clearPractice(practice.id),
            }, 'Скрыть')),
        ] : (practice.status === 'sent'
          ? h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 } },
              !practice.opened && practiceSessionId && canOpen
                ? h('button', {
                    key: 'open', type: 'button', className: 'dsl-btn', onClick: () => openPractice(practice),
                  }, 'Открыть сессию')
                : null,
              h('button', {
                key: 'hide', type: 'button', className: 'dsl-btn', onClick: () => clearPractice(practice.id),
              }, 'Скрыть'))
          : null))
      }

      const onTabKeyDown = event => {
        const index = DASHBOARD_TABS.findIndex(item => item.id === tab)
        let next = null
        if (event.key === 'ArrowRight') next = (index + 1) % DASHBOARD_TABS.length
        else if (event.key === 'ArrowLeft') next = (index - 1 + DASHBOARD_TABS.length) % DASHBOARD_TABS.length
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = DASHBOARD_TABS.length - 1
        if (next === null) return
        event.preventDefault()
        const id = DASHBOARD_TABS[next].id
        setTab(id)
        focusTab(id)
      }
      const tabsNav = h('nav', {
        className: 'dsl-tabs', role: 'tablist', 'aria-label': 'Разделы страницы «Обучение»',
      }, ...DASHBOARD_TABS.map(item => h('button', {
        key: item.id, ref: node => { tabRefs.current[item.id] = node },
        id: 'dsl-tab-' + item.id, type: 'button', role: 'tab', className: 'dsl-tab',
        'aria-selected': tab === item.id,
        'aria-controls': tab === item.id ? 'dsl-panel-' + item.id : undefined,
        tabIndex: tab === item.id ? 0 : -1,
        onClick: () => setTab(item.id), onKeyDown: onTabKeyDown,
      }, item.label)))

      const panelProps = {
        role: 'tabpanel', id: 'dsl-panel-' + tab, 'aria-labelledby': 'dsl-tab-' + tab,
        tabIndex: 0, className: 'dsl-section',
        'aria-busy': loading ? 'true' : 'false',
      }
      const renderAttempt = (row, index) => {
        const ok = row.result === 'верно'
        const confidence = row.confidence === null || row.confidence === undefined
          ? 'уверенность не указана' : `уверенность ${row.confidence}%`
        return h('div', { key: index, className: 'dsl-attempt' },
          h('div', {},
            `${row.kind === 'probe' ? 'Диагностика' : 'Практика'}: `,
            h('span', { className: ok ? 'dsl-ok' : 'dsl-bad' }, row.result ?? '—'),
            ` · ${confidence}`
            + (row.hints ? ` · подсказок: ${row.hints}` : '')
            + (row.at ? ` · ${formatDashboardDate(row.at)}` : ' · время не сохранялось')),
          row.problem ? h('div', { className: 'dsl-muted' }, row.problem) : null)
      }
      const renderLearning = () => {
        const lesson = data?.lesson
        if (!lesson) {
          if (overview?.scope === 'all' && lessons.length > 0) {
            return h('div', { className: 'dsl-card dsl-empty' },
              h('h2', { className: 'dsl-h2' }, 'Выбраны все уроки'),
              h('p', {}, 'Раздел «Обучение» показывает план и шаги одного урока. Выберите урок в списке выше, чтобы продолжить; «Повторение», «Ошибки», «История» и граф работают по всем урокам.'),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' } },
                ...lessons.map(item => h('button', {
                  key: item.id, type: 'button', className: 'dsl-btn',
                  onClick: () => changeLesson(item.id),
                }, item.topic || item.id))))
          }
          return h('div', { className: 'dsl-card dsl-empty' },
            h('h2', { className: 'dsl-h2' }, 'Уроков пока нет'),
            h('p', {}, 'Попросите репетитора в чате с пресетом Learning начать урок. После первых шагов здесь появится структура урока и текущий шаг.'))
        }
        const nodes = Array.isArray(lesson.nodes) ? lesson.nodes : []
        const step = nodes.find(node => node && !node.done) ?? null
        const byId = new Map(nodes.map(node => [node.id, node]))
        const done = nodes.filter(node => node?.done).length
        const pct = nodes.length > 0 ? Math.round(done / nodes.length * 100) : null
        const head = h('div', { key: 'head', className: 'dsl-section-head' },
          h('div', {},
            h('h2', { className: 'dsl-h2' }, lesson.topic || 'Урок'),
            lesson.goal ? h('p', { className: 'dsl-goal' }, lesson.goal) : null),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            lesson.saved ? label('done', '✓ Сохранён в граф')
              : lesson.approved ? label('progress', '◐ План согласован')
                : label('review', '! План не согласован')))
        const progress = h('div', { key: 'progress', className: 'dsl-card dsl-progress' },
          h('div', { className: 'dsl-progress-row' },
            h('span', {}, `Пройдено шагов урока: ${done} из ${nodes.length}`),
            h('span', {}, pct === null ? '—' : `${pct}%`)),
          nodes.length > 0
            ? h('div', {
                className: 'dsl-bar', role: 'progressbar', 'aria-valuemin': 0,
                'aria-valuemax': nodes.length, 'aria-valuenow': done, 'aria-label': 'Прогресс урока',
              }, h('span', { style: { width: `${pct ?? 0}%` } }))
            : null)
        const current = h('div', { key: 'current', className: 'dsl-card dsl-current' },
          h('div', { className: 'dsl-next-label' }, 'Текущий шаг'),
          step ? [
            h('div', { key: 'row', style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
              h('strong', { key: 'title' }, step.title),
              h('span', { key: 'status' }, stepBadge(step)),
              (step.debt ?? 0) > 0
                ? h('span', { key: 'debt', className: 'dsl-badge dsl-badge-error' }, `долг: ${step.debt}`) : null),
            h('div', { key: 'next', className: 'dsl-muted' }, planStepNextAction(step)),
          ] : h('div', { className: 'dsl-muted' },
            !nodes.length
              ? (lesson.approved ? 'Шаги урока ещё не сформированы.' : 'План урока ещё не согласован. Попросите репетитора составить план в чате.')
              : lesson.saved ? 'Все шаги пройдены, урок сохранён в граф знаний.'
                : 'Все шаги пройдены. Осталось объяснить материал своими словами в чате и сохранить урок.'))
        const ideas = nodes.map((node, index) => {
          const status = planStepStatus(node)
          const open = Boolean(expanded === node.id || (expanded === undefined && step && step.id === node.id))
          const bodyId = 'dsl-idea-' + String(node.id).replace(/[^A-Za-z0-9_-]/g, '_')
          const needs = (Array.isArray(node.needs) ? node.needs : []).map(id => {
            const dependency = byId.get(id)
            return dependency
              ? h('span', { key: id }, dependency.title)
              : h('span', { key: id, className: 'dsl-badge dsl-badge-error' }, `нет узла ${id}`)
          })
          const linked = (Array.isArray(data?.propositions) ? data.propositions : []).filter(prop => (
            (prop?.source && prop.source.node === node.id && prop.source.lesson === lesson.id)
            || (Array.isArray(data?.sources) ? data.sources : []).some(source => source
              && source.proposition === prop?.id && source.node === node.id && source.lesson === lesson.id)))
          const activity = nodeRecentActivity(data, node)
          return h('article', { key: node.id, className: 'dsl-card dsl-idea' },
            h('button', {
              type: 'button', className: 'dsl-idea-head', 'aria-expanded': open,
              'aria-controls': bodyId,
              onClick: () => setExpanded(currentValue => (open ? null : node.id)),
            },
            h('span', { className: 'dsl-idea-num' }, `${index + 1}.`),
            h('span', { className: 'dsl-badge dsl-badge-' + status.kind }, `${status.symbol} ${status.label}`),
            h('span', { className: 'dsl-idea-title' }, node.title),
            step && step.id === node.id ? label('progress', 'текущий шаг') : null,
            (node.debt ?? 0) > 0 ? label('error', `долг: ${node.debt}`) : null,
            h('span', { className: 'dsl-chevron', 'aria-hidden': 'true' }, open ? '▾' : '▸')),
            open ? h('div', { id: bodyId, className: 'dsl-idea-body' },
              h('dl', { className: 'dsl-kv' },
                h('dt', {}, 'Предпосылки'),
                h('dd', {}, needs.length > 0 ? needs : h('span', { className: 'dsl-muted' }, 'нет — это опорная идея')),
                h('dt', {}, 'Последние пробы и практика'),
                h('dd', {}, activity.length > 0
                  ? activity.map(renderAttempt)
                  : h('div', { className: 'dsl-muted' }, 'Попыток по этой идее пока нет.')),
                h('dt', {}, 'Связь с графом'),
                h('dd', {}, linked.length > 0
                  ? linked.map(prop => h('button', {
                      key: prop.id, type: 'button', className: 'dsl-link',
                      onClick: () => { setGraphTarget(prop.id); setTab('graph') },
                    }, `${prop.id} · ${prop.text}`))
                  : h('span', { className: 'dsl-muted' }, lesson.saved
                    ? 'Утверждения для этого шага пока не сохранены.'
                    : 'Урок ещё не сохранён — утверждения появятся в графе после итогового пересказа.')),
                h('dt', {}, 'Следующее действие'),
                h('dd', {}, planStepNextAction(node, {
                  hasReviewIdeas: linked.some(prop => prop?.status === 'review'),
                })))) : null)
        })
        return [
          head, progress, current,
          h('p', { key: 'note', className: 'dsl-muted', style: { margin: 0 } },
            'Статусы шагов урока — это прохождение плана. В графе знаний действуют отдельные статусы «Изучено / Требует повторения / Ещё не проверено»: они опираются на практику и срок повторения.'),
          ...(ideas.length > 0
            ? ideas
            : [h('div', { key: 'empty', className: 'dsl-card dsl-empty' },
                h('p', {}, 'Шаги плана появятся после диагностики и согласования плана в чате.') )]),
        ]
      }
      let panel = null
      if (loading && !data) {
        panel = h('div', { ...panelProps },
          h('div', { className: 'dsl-card dsl-skeleton-card', role: 'status', 'aria-live': 'polite' },
            h('div', { className: 'dsl-skeleton dsl-skeleton-title', 'aria-hidden': 'true' }),
            h('div', { className: 'dsl-skeleton dsl-skeleton-line', 'aria-hidden': 'true' }),
            h('div', { className: 'dsl-skeleton dsl-skeleton-line dsl-skeleton-short', 'aria-hidden': 'true' }),
            h('p', { className: 'dsl-muted' }, 'Загрузка данных обучения…')))
      } else if (error) {
        panel = h('div', { ...panelProps },
          h('div', { className: 'dsl-card dsl-empty dsl-error', role: 'alert' },
            h('p', {}, error),
            h('button', { type: 'button', className: 'dsl-btn', onClick: refresh }, 'Повторить')))
      } else if (!cwd) {
        panel = h('div', { ...panelProps },
          h('div', { className: 'dsl-card dsl-empty' },
            h('h2', { className: 'dsl-h2' }, 'Нет открытой рабочей папки'),
            h('p', {}, 'Откройте рабочую сессию в Harness и нажмите «Обновить» — здесь появится обучение по выбранной папке.')))
      } else if (!data) {
        panel = h('div', { ...panelProps }, h('div', { className: 'dsl-card dsl-empty' },
          h('p', {}, 'Нет данных для показа.')))
      } else if (tab === 'learning') {
        panel = h('div', { ...panelProps }, renderLearning())
      } else if (tab === 'review') {
        panel = h('div', { ...panelProps },
          h(ReviewSection, {
            data, now: dataNow, onPractice: runPractice, onTab: setTab, locked: practiceLocked, lessons,
          }))
      } else if (tab === 'errors') {
        panel = h('div', { ...panelProps },
          h(ErrorsSection, { data, onPractice: runPractice, locked: practiceLocked, lessons }))
      } else if (tab === 'history') {
        panel = h('div', { ...panelProps },
          h(HistorySection, { data, period, now: dataNow, lessons }))
      } else if (tab === 'graph') {
        panel = h('div', { ...panelProps },
          h(GraphSection, {
            data, lessons, now: dataNow, onPractice: runPractice, onTab: setTab, locked: practiceLocked,
            scopeKey: [cwd, currentLessonId, data?.workspace?.sessionId ?? ''].join('\n'),
            focusNode: graphTarget,
            onFocusConsumed: () => setGraphTarget(null),
          }))
      } else if (tab === 'progress') {
        panel = h('div', { ...panelProps },
          h(ProgressSection, {
            data, period, now: dataNow, lessonId: currentLessonId, lessons,
          }))
      }

      return h('div', { className: 'dsl-page' },
        h('style', {}, DASHBOARD_STYLES),
        h('div', { className: 'dsl-inner' },
          header, summaryBlock || summarySkeleton, nextBlock, practiceBlock,
          cwd ? h(RemindersCard, {
            key: cwd, data: reminders && reminders.workspace?.cwd === cwd ? reminders : null,
            loading: remindersLoading, error: remindersError,
            busy: remindersBusy, notice: remindersNotice, submit: runReminders,
          }) : null,
          tabsNav, panel))
    }

    return {
      inject: ['slots'],
      createLiveUpdates,
      learningQuestionForm,
      selectLearningQuestion,
      initialLearningDraft,
      buildLearningAnswer,
      saveLearningDraft,
      readLearningDraft,
      clearLearningDraft,
      learningDraftHasInput,
      DICTATION_LIMITS,
      DICTATION_STATUS_URL,
      DICTATION_TRANSCRIBE_URL,
      dictationErrorMessage,
      dictationField,
      dictationFieldKey,
      dictationFieldText,
      dictationInsertText,
      dictationApplyText,
      dictationEnvironment,
      dictationEncodeWave,
      dictationBase64,
      dictationAudioProblem,
      formatDictationTime,
      dictationStatusNotice,
      normalizeDictationSelection,
      DictationRecordingError,
      DictationRequestError,
      DictationRecorder,
      DictationSession,
      defaultDictationTranscribe,
      graphLoadResult,
      resetGraphView,
      clampGraphScale,
      panGraphView,
      zoomGraphAt,
      graphViewTransform,
      DASHBOARD_TABS,
      DASHBOARD_PERIODS,
      DASHBOARD_STATE_KEY,
      normalizeDashboardTab,
      normalizeDashboardPeriod,
      dashboardPeriodLabel,
      dashboardScopeLabel,
      resolveDashboardWorkspace,
      resolveDashboardLesson,
      readDashboardPrefs,
      writeDashboardPrefs,
      formatDashboardDate,
      formatDashboardPercent,
      browserReminderTimeZone,
      normalizeReminderTimeInput,
      normalizeReminderTimeZoneInput,
      buildReminderRequest,
      reminderStatusMeta,
      reminderTaskLines,
      planStepStatus,
      planStepNextAction,
      dashboardSummary,
      dashboardSelectionUpdate,
      nextDashboardAction,
      nodeRecentActivity,
      PRACTICE_SOURCE,
      buildPracticeRequest,
      practiceCapability,
      sendPracticeRequest,
      openPracticeSession,
      copyPracticeText,
      practiceFailureNotice,
      practiceLessonFor,
      HISTORY_RESULTS,
      HISTORY_RESULT_META,
      knowledgeBadge,
      formatDashboardConfidence,
      dashboardNow,
      dashboardTimeOf,
      dashboardLocalDayRange,
      dashboardInPeriod,
      isPseudoAllLesson,
      propositionsInScope,
      dashboardReviewGroups,
      reviewReason,
      dashboardLessonIdsForPractice,
      dashboardHistoryRows,
      progressScopeLessonId,
      progressDayKey,
      progressDayFromKey,
      progressPracticeRows,
      progressDaySeries,
      progressStatusSeries,
      progressQueueSeries,
      progressQueueEmptyText,
      progressDayCaption,
      progressQueueCaption,
      progressRateSegments,
      planDebtNodes,
      GRAPH_LARGE_NODE_LIMIT,
      GRAPH_VIEW_PADDING,
      KNOWLEDGE_STATUSES,
      normalizeKnowledgeStatus,
      graphViewportFit,
      normalizeGraphQuery,
      wrapGraphText,
      buildGraphLayout,
      graphEdgePath,
      graphFilterPropositions,
      graphChainsFor,
      graphNodeLinks,
      graphNodeHistory,
      knowledgeNextStep,
      graphSourceRows,
      apply(ctx) {
        ctx.effect(() => {
          liveUpdates = createLiveUpdates()
          return () => {
            liveUpdates?.close()
            liveUpdates = null
          }
        }, 'dsh-learning: live updates')
        ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: 'dsh-learning' }, props => h(Dashboard, { ...props, appCtx: ctx })))
        ctx.inject(['sidebarRightTabs'], scope => {
          scope.effect(() => scope.sidebarRightTabs.register({
            id: GRAPH_TAB_ID,
            kind: GRAPH_TAB_KIND,
            title: () => 'Граф знаний',
            guide: [{
              id: 'graph', order: 30, title: () => 'Граф знаний',
              description: () => 'Связи и утверждения из learning/graph.svg',
            }],
          }), 'dsh-learning: graph tab type')
          scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
            name: 'sidebar.right.pane.tab', key: GRAPH_TAB_ID,
          }, GraphTab)), 'dsh-learning: graph tab body')
        })
        ctx.slots.inject('conversation.composer', () => ctx.slots.register({
          name: 'conversation.composer',
          priority: -10,
          select: selectLearningQuestion,
        }, LearningQuestionCard))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'dsh-learning', order: 21, label: () => 'Обучение'
        }, props => h('svg', { width: props.size || 18, height: props.size || 18, viewBox: '0 0 24 24',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('path', { d: 'M12 5c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1v14' }))))
        ctx.slots.inject('tool.call.toolview', () => {
          const disposers = Object.entries(titles).map(([key, title]) =>
            ctx.slots.register({ name: 'tool.call.toolview', key }, row(title)))
          return () => { for (const dispose of disposers) dispose() }
        })
      },
    }
  },
})
