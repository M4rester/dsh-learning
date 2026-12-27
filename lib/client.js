/**
 * Карточки инструментов обучения. Обычная карточка dsh выводит JSON вызова с правильным ответом,
 * поэтому здесь вопрос, ответ и разбор показываются только после ответа. Trajectory показывает всё.
 */
window.__ModuleLoader__.load({
  id: 'dsh-learning',
  factory(require) {
    const h = require('react').createElement
    // ---------- голосовой ввод: запись в браузере, распознавание локальным Whisper на сервере dsh ----------
    const BASE = '/plugins/dsh-learning/voice'
    let language = 'ru'

    async function api(path, options) {
      const response = await fetch(`${BASE}/${path}`, { credentials: 'same-origin', ...options })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
      return body
    }

    /** Whisper ждёт WAV 16 кГц, моно, PCM16. */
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

    /**
     * Одна запись: `toggle` начинает и заканчивает, `abort` отменяет. `report(state, message)` обновляет кнопку,
     * `deliver(text)` получает результат.
     */
    function createDictation(report, deliver) {
      let recorder = null
      let run = 0
      const release = () => recorder?.stream.getTracks().forEach(track => track.stop())
      const abort = () => {
        run++
        if (recorder) { recorder.onstop = null; release(); recorder = null }
        report('idle', '')
      }
      /** При первом обращении скачивает модель и показывает прогресс. */
      async function ensureModel(mine) {
        let status = await api('start', { method: 'POST' })
        while (status.state === 'loading') {
          const percent = status.total ? ` ${Math.floor(status.loaded / status.total * 100)}%` : ''
          report('busy', `Готовлю модель распознавания…${percent}`)
          await new Promise(resolve => setTimeout(resolve, 700))
          if (mine !== run) return false
          status = await api('status')
        }
        if (status.state !== 'ready') throw new Error(status.error ?? 'Модель не загрузилась')
        return mine === run
      }
      async function toggle() {
        if (recorder) { recorder.stop(); return }
        const mine = ++run
        try {
          report('busy', 'Подготовка…')
          if (!await ensureModel(mine)) return
          const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
          if (mine !== run) { stream.getTracks().forEach(track => track.stop()); return }
          const chunks = []
          const own = new MediaRecorder(stream)
          const limit = setTimeout(() => own.state === 'recording' && own.stop(), 120_000)
          own.ondataavailable = event => chunks.push(event.data)
          own.onstop = async () => {
            clearTimeout(limit)
            release()
            recorder = null
            report('busy', 'Распознаю…')
            try {
              const body = await toWav(new Blob(chunks, { type: own.mimeType }))
              const { text } = await api(`transcribe?lang=${language}`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body })
              if (mine !== run) return
              if (text) deliver(text)
              report('idle', text ? 'Проверьте текст' : 'Речь не распознана')
            } catch (error) { if (mine === run) report('idle', `Ошибка: ${error.message}`) }
          }
          recorder = own
          own.start()
          report('recording', 'Слушаю…')
        } catch (error) {
          if (mine !== run) return
          report('idle', error.name === 'NotAllowedError' ? 'Нет доступа к микрофону' : `Ошибка: ${error.message}`)
        }
      }
      return { toggle, abort }
    }

    const caption = (state) => state === 'recording' ? '■ Стоп' : state === 'busy' ? '… ждите' : '🎙 Диктовка'

    // Поля вопроса принадлежат React в Harness. Кнопка находится вне его дерева.
    function installVoice() {
      if (typeof document === 'undefined') return () => {}
      const panel = document.createElement('div')
      const button = document.createElement('button')
      const select = document.createElement('select')
      const status = document.createElement('span')
      panel.style.cssText = 'position:fixed;z-index:2147483000;display:none;align-items:center;gap:4px;padding:3px;background:var(--dsw-alias-bg-base,#282828);color:var(--dsw-alias-label-primary,#eee);border:1px solid #777;border-radius:6px;font:12px system-ui;'
      button.type = 'button'
      button.style.cssText = 'cursor:pointer;color:inherit;background:transparent;border:0;padding:4px;'
      button.title = 'Голосовой ввод. Распознаётся на этом компьютере.'
      select.setAttribute('aria-label', 'Язык диктовки')
      select.style.cssText = 'color:#eee;background:#333;border:0;border-radius:3px;'
      for (const [value, label] of [['ru', 'RU'], ['en', 'EN'], ['auto', 'авто']]) select.append(new Option(label, value))
      select.value = language
      select.addEventListener('change', () => { language = select.value })
      status.setAttribute('role', 'status')
      status.style.cssText = 'max-width:260px;white-space:normal;'
      panel.append(button, select, status)
      document.body.append(panel)
      let field = null, target = null, state = 'idle', frame = 0
      const report = (next, message) => {
        state = next
        button.textContent = caption(next)
        button.disabled = next === 'busy'
        status.textContent = message
        if (next === 'idle') select.disabled = false
        schedule()
      }
      const insert = (words) => {
        const el = target
        if (!el?.isConnected || el.disabled) return
        const old = el.value
        const start = el.selectionStart ?? old.length
        const end = el.selectionEnd ?? start
        const prefix = start > 0 && !/\s$/.test(old.slice(0, start)) ? ' ' : ''
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
          .call(el, old.slice(0, start) + prefix + words + old.slice(end))
        const cursor = start + prefix.length + words.length
        el.setSelectionRange(cursor, cursor)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      const dictation = createDictation(report, insert)
      const visible = el => {
        const r = el.getBoundingClientRect()
        return !el.disabled && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight
      }
      const position = () => {
        frame = 0
        const fields = [...document.querySelectorAll('[data-question-key] textarea')].filter(visible)
        field = fields.find(el => el === document.activeElement) ?? (fields.includes(field) ? field : fields[0]) ?? null
        // Пользователь ушёл к другому вопросу: чужой ответ не должен попасть в новое поле.
        if (target && state !== 'idle' && (!target.isConnected || !field || field !== target)) { target = null; dictation.abort() }
        if (!field) { panel.style.display = 'none'; return }
        const rect = field.getBoundingClientRect()
        panel.style.display = 'flex'
        panel.style.left = Math.max(4, Math.min(rect.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 4)) + 'px'
        // Однострочное поле: внутри строки справа, чтобы не закрывать варианты ответа. Высокое: над полем.
        const top = rect.height < 60 ? rect.top + (rect.height - panel.offsetHeight) / 2 : rect.top - panel.offsetHeight - 3
        panel.style.top = Math.max(4, top) + 'px'
      }
      function schedule() { if (!frame) frame = requestAnimationFrame(position) }
      button.textContent = caption('idle')
      button.addEventListener('mousedown', event => event.preventDefault())
      button.addEventListener('click', () => {
        if (state === 'idle') { target = field; select.disabled = true }
        dictation.toggle()
      })
      const observer = new MutationObserver((records) => { if (records.some(r => !panel.contains(r.target))) schedule() })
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

    /** Та же диктовка в основном поле сообщения. */
    function ComposerMic({ inputActions, useInput }) {
      const React = require('react')
      const draft = useInput(s => s)?.draft ?? ''
      const latest = React.useRef(draft)
      latest.current = draft
      const [view, setView] = React.useState({ state: 'idle', message: '' })
      const dictation = React.useMemo(() => createDictation(
        (state, message) => setView({ state, message }),
        words => inputActions.setDraft(latest.current ? `${latest.current.replace(/\s+$/, '')} ${words}` : words),
      ), [inputActions])
      React.useEffect(() => () => dictation.abort(), [dictation])
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 } },
        view.message && h('span', { role: 'status', style: { opacity: 0.7, maxWidth: 220 } }, view.message),
        h('button', { type: 'button', disabled: view.state === 'busy', onClick: dictation.toggle, 'aria-label': 'Диктовка',
          title: 'Голосовой ввод. Распознаётся на этом компьютере.',
          style: { cursor: 'pointer', background: 'transparent', color: view.state === 'recording' ? '#d9534f' : 'inherit', border: 0, font: 'inherit' } },
          view.state === 'recording' ? '■' : '🎙'))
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
    return {
      inject: ['slots'],
      apply(ctx) {
        const removeVoice = installVoice()
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register(
          { name: 'conversation.input.right', id: 'dsh-learning-voice', order: 20 }, ComposerMic))
        ctx.slots.inject('tool.call.toolview', () => {
          const disposers = Object.entries(titles).map(([key, title]) =>
            ctx.slots.register({ name: 'tool.call.toolview', key }, row(title)))
          return () => { for (const dispose of disposers) dispose() }
        })
        return removeVoice
      },
    }
  },
})

