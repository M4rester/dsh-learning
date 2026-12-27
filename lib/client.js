window.__ModuleLoader__.load({
  id: 'dsh-learning',
  factory(require) {

    const React = require('react')
    const h = React.createElement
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
      apply(ctx) {
        ctx.effect(() => {
          liveUpdates = createLiveUpdates()
          return () => {
            liveUpdates?.close()
            liveUpdates = null
          }
        }, 'dsh-learning: live updates')
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh-learning' }, Dashboard))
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
