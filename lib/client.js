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
              typeof event.cwd === 'string' && workspacePathKey(event.cwd) === key))) listener(update)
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
      if (typeof raw === 'string' && !raw.trim()) return null
      if (typeof raw !== 'number' && typeof raw !== 'string') return null
      const numeric = Number(raw)
      return Number.isFinite(numeric) ? Math.max(0, Math.min(100, Math.round(numeric))) : null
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
        const confidence = normalizeConfidence(values[item.confidence.id]) ?? 50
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
      if (!lesson) {
        return {
          label: 'Начните урок в чате с пресетом Learning: после диагностики здесь появятся шаги, повторения и прогресс.',
          button: 'К разделу «Обучение»', tab: 'learning',
        }
      }
      if (!lesson.approved) {
        return {
          label: 'План урока ещё не согласован. Согласуйте его в чате с репетитором.',
          button: 'К разделу «Обучение»', tab: 'learning',
        }
      }
      const overview = dashboardSummary(data)
      if (overview.reviewCount > 0) {
        // «Наступившие» = срок <= now, то есть статус review по D3. Ярлыки overdue/today
        // относятся только к очереди повторений и здесь не используются.
        const all = Array.isArray(data.propositions) ? data.propositions : []
        const due = all.filter(row => row?.status === 'review'
          && (overview.scope === 'all' || (Array.isArray(row.lessonIds) && row.lessonIds.includes(lesson.id))))
        const names = due.slice(0, 2).map(row => `«${row.text}»`).join(', ')
        return {
          label: `Повторить ${overview.reviewCount} ${pluralRu(overview.reviewCount, 'идею', 'идеи', 'идей')}${names ? `: ${names}${due.length > 2 ? ' и ещё…' : ''}` : ''}`,
          button: 'К повторению', tab: 'review',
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
.dsl-page { height: 100%; overflow: auto; box-sizing: border-box; padding: 20px; color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-alias-bg-base, transparent); }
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
.dsl-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2, #f0f2f5); }
.dsl-btn:disabled { opacity: .5; cursor: not-allowed; }
.dsl-btn-primary { background: var(--dsw-alias-brand-primary, #2f6fe4); border-color: var(--dsw-alias-brand-primary, #2f6fe4); color: #fff; }
.dsl-card { background: var(--dsw-alias-bg-layer-1, transparent); border: 1px solid var(--dsw-alias-border-l1, #e4e8ee); border-radius: 12px; padding: 14px 16px; }
.dsl-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
.dsl-stat-label { font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-stat-value { font-size: 24px; font-weight: 600; margin-top: 4px; font-variant-numeric: tabular-nums; }
.dsl-stat-value small { font-size: 14px; font-weight: 500; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-stat-note { font-size: 11px; color: var(--dsw-alias-label-secondary, #6b7280); margin-top: 4px; }
.dsl-bar { height: 6px; background: var(--dsw-alias-bg-layer-2, #f0f2f5); border-radius: 99px; overflow: hidden; margin-top: 8px; }
.dsl-bar > span { display: block; height: 100%; background: var(--dsw-alias-brand-primary, #2f6fe4); border-radius: inherit; }
.dsl-next { border-left: 4px solid var(--dsw-alias-brand-primary, #2f6fe4); display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; }
.dsl-next-label { font-size: 11px; text-transform: uppercase; letter-spacing: .07em; color: var(--dsw-alias-label-secondary, #6b7280); font-weight: 600; }
.dsl-next-text { margin-top: 3px; }
.dsl-tabs { display: flex; gap: 2px; overflow-x: auto; border-bottom: 1px solid var(--dsw-alias-border-l1, #e4e8ee); scrollbar-width: thin; }
.dsl-tab { border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary, #6b7280); padding: 9px 12px; font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap; }
.dsl-tab:hover { color: var(--dsw-alias-label-primary, inherit); }
.dsl-tab[aria-selected="true"] { color: var(--dsw-alias-label-primary, inherit); border-bottom-color: var(--dsw-alias-brand-primary, #2f6fe4); font-weight: 600; }
.dsl-section { display: grid; gap: 12px; padding-top: 4px; }
.dsl-section-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start; justify-content: space-between; }
.dsl-h2 { margin: 0; font-size: 19px; }
.dsl-goal { margin: 4px 0 0; color: var(--dsw-alias-label-secondary, #6b7280); max-width: 78ch; white-space: pre-wrap; }
.dsl-badge { display: inline-flex; align-items: center; gap: 4px; border-radius: 99px; padding: 2px 8px; font-size: 11px; font-weight: 600; background: var(--dsw-alias-bg-layer-2, #eef1f5); color: var(--dsw-alias-label-primary, inherit); border: 1px solid transparent; white-space: nowrap; }
.dsl-badge-done { color: var(--dsw-alias-state-success-primary, #18794e); background: var(--dsw-alias-state-success-soft, #e7f5ec); }
.dsl-badge-review { color: var(--dsw-alias-state-warn-primary, #8f5600); background: var(--dsw-alias-state-warn-soft, #fff3d9); }
.dsl-badge-progress { color: var(--dsw-alias-brand-primary, #2f6fe4); background: var(--dsw-alias-brand-soft, #e9f1ff); }
.dsl-badge-idle { color: var(--dsw-alias-state-idle-primary, #667180); background: var(--dsw-alias-state-idle-soft, #eef1f5); }
.dsl-badge-error { color: var(--dsw-alias-state-error-primary, #b42318); background: var(--dsw-alias-state-error-soft, #fdeceb); }
.dsl-progress { display: grid; gap: 4px; }
.dsl-progress-row { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-current { border-left: 4px solid var(--dsw-alias-brand-primary, #2f6fe4); display: grid; gap: 4px; }
.dsl-muted { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; }
.dsl-idea { padding: 0; overflow: hidden; }
.dsl-idea-head { width: 100%; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 11px 14px; background: transparent; border: 0; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.dsl-idea-head:hover { background: var(--dsw-alias-bg-layer-2, #f0f2f5); }
.dsl-idea-num { color: var(--dsw-alias-label-secondary, #6b7280); font-size: 12px; min-width: 20px; }
.dsl-idea-title { font-weight: 600; flex: 1; min-width: 140px; }
.dsl-chevron { color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-idea-body { padding: 12px 14px 14px 42px; border-top: 1px solid var(--dsw-alias-border-l1, #e4e8ee); display: grid; gap: 10px; }
.dsl-kv { display: grid; grid-template-columns: minmax(120px, 160px) 1fr; gap: 6px 12px; margin: 0; font-size: 13px; }
.dsl-kv dt { color: var(--dsw-alias-label-secondary, #6b7280); }
.dsl-kv dd { margin: 0; min-width: 0; }
.dsl-attempt { padding: 7px 9px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2, #f0f2f5); margin-top: 5px; font-size: 12.5px; }
.dsl-ok { color: var(--dsw-alias-state-success-primary, #18794e); }
.dsl-bad { color: var(--dsw-alias-state-error-primary, #b42318); }
.dsl-empty { text-align: center; padding: 26px 18px; display: grid; gap: 8px; justify-items: center; }
.dsl-empty p { margin: 0; color: var(--dsw-alias-label-secondary, #6b7280); max-width: 64ch; }
.dsl-error { border-color: var(--dsw-alias-state-error-primary, #b42318); background: var(--dsw-alias-state-error-soft, #fdeceb); color: var(--dsw-alias-state-error-primary, #b42318); }
.dsl-link { border: 0; background: transparent; padding: 0; color: var(--dsw-alias-brand-primary, #2f6fe4); font: inherit; text-decoration: underline; cursor: pointer; text-align: left; }
.dsl-page :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #2f6fe4); outline-offset: 2px; border-radius: 6px; }
@media (max-width: 640px) { .dsl-page { padding: 12px; } .dsl-kv { grid-template-columns: 1fr; } .dsl-idea-body { padding-left: 14px; } }
@media (prefers-reduced-motion: reduce) { .dsl-page *, .dsl-page *::before, .dsl-page *::after { transition: none !important; animation: none !important; } }
`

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
      const lastScope = React.useRef('')
      const [practice, setPractice] = React.useState(null)
      const practiceSeq = React.useRef(0)
      const practiceSessionId = typeof data?.workspace?.sessionId === 'string' ? data.workspace.sessionId : ''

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
              const chosen = resolveDashboardLesson(body.lessons, preferredLesson.current,
                body.activeLessonId ?? body.lesson?.id)
              if (chosen && chosen.id === preferredLesson.current && chosen.id !== body.lesson?.id) {
                setLessonId(chosen.id)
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
        preferredLesson.current = prefsRef.current.lessons?.[value] ?? ''
        setLessonId('')
        setCwd(value)
        setData(null)
        setError('')
        setLoading(true)
      }
      const changeLesson = value => {
        preferredLesson.current = ''
        setLessonId(value)
        setData(null)
        setError('')
        setLoading(true)
      }
      const changePeriod = value => {
        setPeriod(normalizeDashboardPeriod(value))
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

      const overview = data ? dashboardSummary(data) : null
      const lessons = Array.isArray(data?.lessons) ? data.lessons : []
      const currentLessonId = lessonId || data?.lesson?.id || ''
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
              ? lessons.map(item => h('option', { key: item.id, value: item.id },
                `${item.topic || 'Без темы'}${item.saved ? ' · сохранён' : item.approved ? ' · в работе' : ' · план не согласован'}`))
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
              overview.nodesTotal > 0 ? 'шаги плана урока' : 'План урока ещё не сформирован',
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
        disabled: Boolean(action.practice && practice && (practice.status === 'sending' || practice.status === 'sent')),
        onClick: () => {
          if (action.practice && data?.lesson) {
            runPractice({ lessonId: data.lesson.id, lessonTopic: data.lesson.topic })
          } else {
            setTab(action.tab)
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
        const node = tabRefs.current[id]
        if (node && typeof node.focus === 'function') node.focus()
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
                      onClick: () => setTab('graph'),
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
      const renderPlaceholder = tabId => {
        const messages = {
          review: `Подробный раздел повторения появится в следующем обновлении. Уже загружено: идей к повторению — ${overview?.reviewCount ?? 0}.`,
          graph: 'Интерактивный граф появится в следующем обновлении. Сейчас граф доступен во вкладке «Граф знаний» в правой панели.',
          progress: 'Графики прогресса появятся в следующем обновлении.',
          errors: `Раздел ошибок появится в следующем обновлении. Ошибок за период: ${overview?.hasPractice ? overview.errors : 'нет данных'}.`,
          history: 'Раздел истории появится в следующем обновлении.',
        }
        return h('div', { className: 'dsl-card dsl-empty' },
          h('h2', { className: 'dsl-h2' },
            DASHBOARD_TABS.find(item => item.id === tabId)?.label || 'Раздел'),
          h('p', {}, messages[tabId] || 'Раздел появится в следующем обновлении.'))
      }
      let panel = null
      if (loading && !data) {
        panel = h('div', { ...panelProps },
          h('div', { className: 'dsl-card dsl-empty', role: 'status', 'aria-live': 'polite' },
            h('p', {}, 'Загрузка данных обучения…')))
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
      } else {
        panel = h('div', { ...panelProps }, renderPlaceholder(tab))
      }

      return h('div', { className: 'dsl-page' },
        h('style', {}, DASHBOARD_STYLES),
        h('div', { className: 'dsl-inner' },
          header, summaryBlock, nextBlock, practiceBlock, tabsNav, panel))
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
      planStepStatus,
      planStepNextAction,
      dashboardSummary,
      nextDashboardAction,
      nodeRecentActivity,
      PRACTICE_SOURCE,
      buildPracticeRequest,
      practiceCapability,
      sendPracticeRequest,
      openPracticeSession,
      copyPracticeText,
      practiceFailureNotice,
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
