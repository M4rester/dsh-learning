window.__ModuleLoader__.load({
  id: 'dsh-learning',
  factory(require) {

    const React = require('react')
    const h = React.createElement
    const DONT_KNOW = 'Не знаю'
    // Harness owns provider selection and transcription. Only question fields need a recording control.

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
            if (typeof data?.sessionId !== 'string' || !data.sessionId) return
            if (typeof data?.tool !== 'string' || !data.tool.startsWith('learn_')) return
            pending.push({ sessionId: data.sessionId, tool: data.tool })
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
        draft[item.confidence.id] = 50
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
        byId.set(confidenceId, { id: confidenceId, selected: [], custom: String(confidence) })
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
      if (raw === undefined || raw === null || raw === '') return 50
      const numeric = Number(raw)
      return Number.isFinite(numeric) ? Math.max(0, Math.min(100, Math.round(numeric))) : 50
    }

    const LEARNING_DRAFT_PREFIX = 'dsh-learning:draft:'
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
          version: 1,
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
        if (normalizeConfidence(values?.[item.confidence.id]) !== 50) return true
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
      if (!saved || saved.version !== 1 || saved.signature !== learningQuestionSignature(questions)) {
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

    function createDictation(speech, report, deliver) {
      let recorder = null, stream = null, controller = null, timer = null, generation = 0
      const release = () => {
        clearTimeout(timer)
        stream?.getTracks().forEach(track => track.stop())
        stream = null
      }
      const abort = () => {
        generation++
        controller?.abort()
        if (recorder) {
          recorder.onstop = null
          if (recorder.state === 'recording') recorder.stop()
          recorder = null
        }
        release()
        report('idle', '')
      }
      async function toggle() {
        if (recorder?.state === 'recording') { recorder.stop(); return }
        const mine = ++generation
        try {
          report('busy', 'Проверяю настройки Harness…')
          const result = await speech.catalog()
          if (!result.ok) throw new Error(result.error?.message ?? 'Сервис речи недоступен')
          const catalog = result.value
          const selection = catalog.selection
          if (!selection?.providerId) throw new Error('Выберите провайдер в плагине «Голосовой ввод»')
          const provider = catalog.providers.find(p => p.id === selection.providerId)
          if (!provider || !['ready', 'standby'].includes(provider.preparation?.phase)) {
            throw new Error('Подготовьте провайдер в настройках «Голосовой ввод»')
          }
          if (mine !== generation) return
          if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            throw new Error('Запись звука недоступна в этом окне')
          }
          const acquired = await navigator.mediaDevices.getUserMedia({ audio: true })
          if (mine !== generation) { acquired.getTracks().forEach(t => t.stop()); return }
          stream = acquired
          const own = new MediaRecorder(stream)
          const chunks = []
          own.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
          own.onerror = () => { abort(); report('idle', 'Ошибка записи звука') }
          own.onstop = async () => {
            release()
            recorder = null
            if (mine !== generation) return
            report('busy', 'Распознаю…')
            controller = new AbortController()
            try {
              const wav = await toWav(new Blob(chunks, { type: own.mimeType }))
              if (wav.size > catalog.maxAudioBytes) throw new Error('Запись превышает лимит Harness')
              const bytes = new Uint8Array(await wav.arrayBuffer())
              let binary = ''
              for (let i = 0; i < bytes.length; i += 8192) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
              }
              const response = await speech.transcribe({
                audioBase64: btoa(binary), providerId: selection.providerId, language: selection.language,
              }, controller.signal)
              if (mine !== generation) return
              if (!response.ok) throw new Error(response.error?.message ?? 'Ошибка распознавания')
              const words = response.value.text?.trim()
              if (words) deliver(words)
              report('idle', words ? 'Проверьте текст' : 'Речь не распознана')
            } catch (error) {
              if (mine === generation) report('idle', 'Ошибка: ' + error.message)
            }
          }
          recorder = own
          own.start()
          const seconds = Math.max(1, Math.min(120, catalog.maxDurationSeconds || 120,
            Math.floor(((catalog.maxAudioBytes || 3840044) - 44) / 32000)))
          timer = setTimeout(() => { if (own.state === 'recording') own.stop() }, seconds * 1000)
          report('recording', 'Слушаю…')
        } catch (error) {
          if (mine !== generation) return
          release()
          report('idle', error.name === 'NotAllowedError' ? 'Нет доступа к микрофону' : 'Ошибка: ' + error.message)
        }
      }
      return { toggle, abort }
    }

    function installVoice(speech) {
      if (typeof document === 'undefined') return () => {}
      const panel = document.createElement('div')
      const button = document.createElement('button')
      const status = document.createElement('span')
      panel.style.cssText = 'position:fixed;z-index:2147483000;display:none;align-items:center;gap:6px;padding:4px;background:var(--dsw-alias-bg-base,#282828);color:var(--dsw-alias-label-primary,#eee);border:1px solid #777;border-radius:6px;font:12px system-ui;'
      button.type = 'button'
      button.style.cssText = 'cursor:pointer;color:inherit;background:transparent;border:0;padding:4px;'
      button.title = 'Диктовка через голосовой ввод Harness'
      status.setAttribute('role', 'status')
      status.style.cssText = 'max-width:260px;white-space:normal;'
      panel.append(button, status)
      document.body.append(panel)
      let field = null, target = null, state = 'idle', frame = 0
      const report = (next, message) => {
        state = next
        button.textContent = next === 'recording' ? '■ Стоп' : next === 'busy' ? '…' : '🎙 Диктовка'
        button.disabled = next === 'busy'
        status.textContent = message
        schedule()
      }
      const insert = words => {
        const el = target
        if (!el?.isConnected || el.disabled) return
        const old = el.value, start = el.selectionStart ?? old.length, end = el.selectionEnd ?? start
        const prefix = start > 0 && !/\s$/.test(old.slice(0, start)) ? ' ' : ''
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
          .call(el, old.slice(0, start) + prefix + words + old.slice(end))
        const cursor = start + prefix.length + words.length
        el.setSelectionRange(cursor, cursor)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      const dictation = createDictation(speech, report, insert)
      const visible = el => {
        const r = el.getBoundingClientRect()
        return !el.disabled && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight
      }
      const position = () => {
        frame = 0
        const fields = [...document.querySelectorAll('[data-question-key] textarea')].filter(visible)
        field = fields.find(el => el === document.activeElement) ?? (fields.includes(field) ? field : fields[0]) ?? null
        if (target && state !== 'idle' && (!target.isConnected || field !== target)) {
          target = null
          dictation.abort()
        }
        if (!field) { panel.style.display = 'none'; return }
        const rect = field.getBoundingClientRect()
        panel.style.display = 'flex'
        panel.style.left = Math.max(4, Math.min(rect.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 4)) + 'px'
        panel.style.top = Math.max(4, rect.top - panel.offsetHeight - 3) + 'px'
      }
      function schedule() { if (!frame) frame = requestAnimationFrame(position) }
      button.textContent = '🎙 Диктовка'
      button.addEventListener('mousedown', event => event.preventDefault())
      button.addEventListener('click', () => {
        if (state === 'idle') target = field
        void dictation.toggle()
      })
      const observer = new MutationObserver(records => { if (records.some(r => !panel.contains(r.target))) schedule() })
      observer.observe(document.body, { childList: true, subtree: true })
      window.addEventListener('resize', schedule)
      window.addEventListener('scroll', schedule, true)
      document.addEventListener('focusin', schedule)
      schedule()
      return () => {
        dictation.abort()
        observer.disconnect()
        if (frame) cancelAnimationFrame(frame)
        window.removeEventListener('resize', schedule)
        window.removeEventListener('scroll', schedule, true)
        document.removeEventListener('focusin', schedule)
        panel.remove()
      }
    }


    async function toWav(blob) {
      const context = new AudioContext()
      try {
        const decoded = await context.decodeAudioData(await blob.arrayBuffer())
        const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * 16000)), 16000)
        const source = offline.createBufferSource()
        source.buffer = decoded
        source.connect(offline.destination)
        source.start()
        const samples = (await offline.startRendering()).getChannelData(0)
        const view = new DataView(new ArrayBuffer(44 + samples.length * 2))
        const ascii = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
        ascii(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); ascii(8, 'WAVEfmt ')
        view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
        view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true)
        view.setUint16(34, 16, true); ascii(36, 'data'); view.setUint32(40, samples.length * 2, true)
        samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true))
        return new Blob([view.buffer], { type: 'audio/wav' })
      } finally { await context.close() }
    }
    const titles = {
      learn_start: 'Урок', learn_probe: 'Диагностика', learn_plan: 'План урока', learn_predict: 'Прогноз',
      learn_check: 'Проверка понимания', learn_recap: 'Своими словами', learn_save: 'Сохранение в граф знаний', learn_graph: 'Граф знаний',
      learn_problem: 'Задача', learn_grade: 'Результат практики',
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
      if (!form) return null

      const ready = Boolean(snapshot) && snapshot.channel !== 'none' && snapshot.closed !== true
      const answer = buildLearningAnswer(questions, values)
      const canSubmit = Boolean(answer) && ready && !sending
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
        const confidence = Number(values[item.confidence.id] ?? 50)
        const heading = [
          item.answer.header && h('div', { style: { fontSize: 12, opacity: 0.65 } }, item.answer.header),
          h('div', { style: { fontWeight: 600, whiteSpace: 'pre-wrap' } }, item.answer.question),
        ]
        const body = item.kind === 'open'
          ? [
              h('textarea', {
                value: typeof raw === 'string' ? raw : '',
                'aria-label': 'Мои мысли: ' + item.answer.question, rows: 4, placeholder: 'Мои мысли',
                onChange: event => update(item.answer.id, event.target.value),
                style: { ...textareaStyle, minHeight: 96 },
              }),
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
                value: raw && typeof raw === 'object' ? raw.custom ?? '' : '',
                'aria-label': 'Свой ответ: ' + item.answer.question, rows: 2,
                placeholder: 'Свой ответ (заменит выбранный вариант)',
                onChange: event => update(item.answer.id, { selected: null, custom: event.target.value }),
                style: textareaStyle,
              }),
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
      const thoughts = form.thoughts && h('div', {
        key: form.thoughts.id, style: { display: 'grid', gap: 6, paddingTop: 10, borderTop: '1px solid #7773' },
      },
      h('div', { style: { fontWeight: 600 } }, 'Мои мысли'),
      h('div', { style: { fontSize: 13, opacity: 0.75, whiteSpace: 'pre-wrap' } }, form.thoughts.question),
      h('textarea', {
        value: typeof values[form.thoughts.id] === 'string' ? values[form.thoughts.id] : '',
        'aria-label': 'Мои мысли', rows: 3, placeholder: 'Сырые мысли, сомнения, догадки',
        onChange: event => update(form.thoughts.id, event.target.value), style: textareaStyle,
      }))
      return h('div', {
        'data-question-key': pending.key,
        style: {
          display: 'grid', gap: 10, padding: 12, margin: '8px 0', border: '1px solid #7775',
          borderRadius: 9, maxHeight: '60vh', overflowY: 'auto', color: 'inherit', fontSize: 14,
        },
      },
      ...items,
      thoughts,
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
    const tabs = ['Обучение', 'Повторение', 'Граф знаний', 'Прогресс', 'Ошибки', 'История']
    const card = (key, title, detail) => h('div', {
      key, style: { padding: 14, marginBottom: 8, border: '1px solid #7775', borderRadius: 9 }
    }, h('div', { style: { fontWeight: 600, whiteSpace: 'pre-wrap' } }, title),
      detail && h('div', { style: { opacity: .75, marginTop: 6, whiteSpace: 'pre-wrap' } }, detail))
    const date = value => {
      if (!value) return '—'
      const d = new Date(value)
      return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString()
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
    function Dashboard() {
      const [tab, setTab] = React.useState(0)
      const [spaces, setSpaces] = React.useState([])
      const [session, setSession] = React.useState('')
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [loading, setLoading] = React.useState(true)
      const [refresh, setRefresh] = React.useState(0)
      React.useEffect(() => {
        if (!liveUpdates) return
        return liveUpdates.subscribeSession(session, () => setRefresh(n => n + 1))
      }, [session])
      React.useEffect(() => {
        const abort = new AbortController()
        setLoading(true); setError(''); setData(null)
        const get = async suffix => {
          const response = await fetch('/plugins/dsh-learning/dashboard' + suffix, { signal: abort.signal })
          const body = await response.json()
          if (!response.ok) throw new Error(body.error || 'Ошибка загрузки')
          return body
        }
        ;(async () => {
          const list = await get('')
          if (abort.signal.aborted) return
          setSpaces(list.workspaces)
          const chosen = list.workspaces.find(s => s.id === session)?.id ?? list.workspaces[0]?.id ?? ''
          if (chosen !== session) { setSession(chosen); return }
          if (chosen) {
            const result = await get('?session=' + encodeURIComponent(chosen))
            if (!abort.signal.aborted) setData(result)
          }
        })().catch(e => { if (!abort.signal.aborted) setError(e.message) })
          .finally(() => { if (!abort.signal.aborted) setLoading(false) })
        return () => abort.abort()
      }, [session, refresh])
      const props = data?.propositions ?? []
      const byId = new Map(props.map(p => [p.id, p]))
      const nodes = data?.lesson?.nodes ?? []
      const practice = data?.practice ?? []
      const attempts = data?.attempts ?? []
      const due = new Set(data?.due ?? [])
      let content = []
      if (data) switch (tab) {
        case 0:
          content = data.lesson ? [
            h('h2', { key: 'topic' }, data.lesson.topic),
            h('p', { key: 'goal' }, data.lesson.goal),
            ...nodes.map(n => card(n.id, (n.done ? '✓ ' : '○ ') + n.title, [n.debt ? 'Требует повторения: ' + n.debt : '', n.needs?.length ? 'Зависит от: ' + n.needs.join(', ') : ''].filter(Boolean).join(' · '))),
            h('p', { key: 'saved' }, data.lesson.saved ? 'Урок сохранён в граф знаний' : 'Урок ещё не сохранён')
          ] : [h('p', { key: 'empty' }, 'Уроков пока нет. Попросите агента начать обучение в этой рабочей папке.')]
          break
        case 1:
          content = props.filter(p => due.has(p.id)).map(p => card(p.id, p.text,
            p.review ? 'Срок: ' + date(p.review.due) : 'Ещё не проверялось'))
          break
        case 2:
          content = [
            ...props.map(p => card(p.id, p.id + ' · ' + p.text, p.source || '')),
            ...data.chains.map((c, i) => card('chain-' + i, 'Связь',
              c.premises.join(' + ') + ' → ' + c.conclusion))
          ]
          break
        case 3:
          content = [card('nodes', 'Узлы урока', nodes.filter(n => n.done).length + ' из ' + nodes.length),
            card('props', 'Утверждения', String(props.length)),
            card('due', 'К повторению', String(due.size)),
            card('practice', 'Практика', practice.filter(p => p.solved).length + ' успешных из ' + practice.length)]
          break
        case 4:
          content = [
            ...nodes.filter(n => n.debt > 0).map(n => card('node-' + n.id, n.title, 'Пробелы: ' + n.debt)),
            ...practice.filter(p => !p.solved).map((p, i) => card('error-' + i,
              p.problem || 'Неуспешная практика', date(p.at)))
          ]
          break
        case 5:
          content = [...practice.map((p, i) => card('p-' + i, p.problem || 'Практика',
            date(p.at) + (p.solved ? ' · успешно' : ' · требуется повторение'))),
            ...attempts.map((a, i) => card('a-' + i, a.problem || 'Попытка', date(a.at)))]
          break
      }
      const btn = (label, action, selected) => h('button', {
        key: label, type: 'button', onClick: action, 'aria-pressed': !!selected,
        style: { color: 'inherit', cursor: 'pointer', border: '1px solid #7776', borderRadius: 7,
          background: selected ? '#7774' : 'transparent', padding: '7px 12px' }
      }, label)
      return h('div', { style: { height: '100%', overflow: 'auto', padding: 24, color: 'inherit' } },
        h('div', { style: { maxWidth: 1050, margin: '0 auto' } },
          h('h1', {}, 'Обучение'),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 18 } },
            h('select', { value: session, onChange: e => setSession(e.target.value),
              'aria-label': 'Рабочая папка', style: { color: 'inherit', background: 'transparent', padding: 6 } },
              ...spaces.map(s => h('option', { key: s.id, value: s.id, style: { color: '#222' } }, s.label))),
            btn('Обновить', () => liveUpdates ? liveUpdates.refresh() : setRefresh(n => n + 1))),
          h('nav', { 'aria-label': 'Разделы обучения', style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 18 } },
            ...tabs.map((name, i) => btn(name, () => setTab(i), tab === i))),
          h('h2', {}, tabs[tab]),
          loading ? h('p', {}, 'Загрузка…') : error ? h('p', { role: 'alert' }, error)
            : !session ? h('p', {}, 'Откройте рабочую сессию в Harness.')
            : content.length ? content : h('p', {}, 'Пока нет данных в этом разделе.')))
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
      graphLoadResult,
      resetGraphView,
      clampGraphScale,
      panGraphView,
      zoomGraphAt,
      graphViewTransform,
      apply(ctx) {
        ctx.effect(() => {
          liveUpdates = createLiveUpdates()
          return () => {
            liveUpdates?.close()
            liveUpdates = null
          }
        }, 'dsh-learning: live updates')
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh-learning' }, Dashboard))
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
        ctx.inject(['remote.speech'], scope => {
          scope.effect(() => installVoice(scope.remote.speech), 'dsh-learning: question dictation')
        })
        ctx.slots.inject('tool.call.toolview', () => {
          const disposers = Object.entries(titles).map(([key, title]) =>
            ctx.slots.register({ name: 'tool.call.toolview', key }, row(title)))
          return () => { for (const dispose of disposers) dispose() }
        })
      },
    }
  },
})
