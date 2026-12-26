/**
 * Карточки инструментов обучения. Обычная карточка dsh выводит JSON вызова с правильным ответом,
 * поэтому здесь вопрос, ответ и разбор показываются только после ответа. Trajectory показывает всё.
 */
window.__ModuleLoader__.load({
  id: 'dsh-learning',
  factory(require) {
    const h = require('react').createElement
    // Поля вопроса принадлежат React в Harness. Кнопка находится вне его дерева.
    function installVoice() {
      if (typeof document === 'undefined') return () => {}
      const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition
      const panel = document.createElement('div')
      const button = document.createElement('button')
      const language = document.createElement('select')
      const status = document.createElement('span')
      panel.style.cssText = 'position:fixed;z-index:2147483000;display:none;align-items:center;gap:4px;padding:3px;background:var(--background,#282828);color:var(--foreground,#eee);border:1px solid #777;border-radius:6px;font:12px system-ui;'
      button.type = 'button'
      button.textContent = '🎙 Диктовка'
      button.style.cssText = 'cursor:pointer;color:inherit;background:transparent;border:0;padding:4px;'
      button.title = 'Голосовой ввод через распознавание браузера. Аудио может обрабатываться сервисом браузера.'
      language.setAttribute('aria-label', 'Язык диктовки')
      language.style.cssText = 'color:inherit;background:#333;border:0;border-radius:3px;'
      for (const [value, label] of [['ru-RU', 'RU'], ['en-US', 'EN'], ['uk-UA', 'UK'], ['de-DE', 'DE'], ['es-ES', 'ES']]) {
        const option = document.createElement('option')
        option.value = value
        option.textContent = label
        language.append(option)
      }
      if (navigator.language?.startsWith('en')) language.value = 'en-US'
      status.setAttribute('role', 'status')
      status.style.cssText = 'max-width:230px;white-space:normal;'
      panel.append(button, language, status)
      document.body.append(panel)
      let field = null, recording = null, frame = 0, target = null
      const selector = '[data-question-key] textarea'
      const stop = () => {
        const active = recording
        recording = null
        target = null
        if (active) { try { active.abort() } catch {} }
        button.textContent = '🎙 Диктовка'
        button.disabled = false
        language.disabled = false
      }
      const visible = el => {
        const r = el.getBoundingClientRect()
        return !el.disabled && r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight
      }
      const position = () => {
        frame = 0
        const fields = [...document.querySelectorAll(selector)].filter(visible)
        const focused = fields.find(el => el === document.activeElement)
        field = focused ?? (fields.includes(field) ? field : fields[0]) ?? null
        if (recording && (!target?.isConnected || !visible(target) || field !== target)) stop()
        if (!field) { panel.style.display = 'none'; return }
        const rect = field.getBoundingClientRect()
        panel.style.display = 'flex'
        const width = panel.offsetWidth
        const height = panel.offsetHeight
        panel.style.left = Math.max(4, Math.min(rect.right - width, window.innerWidth - width - 4)) + 'px'
        panel.style.top = Math.max(4, rect.top - height - 3) + 'px'
      }
      const schedule = () => { if (!frame) frame = requestAnimationFrame(position) }
      const insert = (el, words) => {
        if (!el.isConnected || el.disabled || !words.trim()) return
        const old = el.value
        const start = el.selectionStart ?? old.length
        const end = el.selectionEnd ?? start
        const prefix = start > 0 && !/\s$/.test(old.slice(0, start)) ? ' ' : ''
        const value = old.slice(0, start) + prefix + words.trim() + old.slice(end)
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        setter.call(el, value)
        const cursor = start + prefix.length + words.trim().length
        el.setSelectionRange(cursor, cursor)
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      button.addEventListener('click', () => {
        if (recording) {
          button.disabled = true
          status.textContent = 'Завершение диктовки…'
          try { recording.stop() } catch { stop(); button.disabled = false }
          return
        }
        if (!field?.isConnected) return
        if (!Recognition) {
          status.textContent = 'Браузер не поддерживает диктовку. В Windows нажмите Win+H в поле ответа.'
          field.focus()
          schedule()
          return
        }
        const el = field
        el.focus()
        const speech = new Recognition()
        speech.lang = language.value
        speech.continuous = true
        speech.interimResults = true
        recording = speech
        target = el
        button.textContent = '■ Стоп'
        language.disabled = true
        status.textContent = 'Подключение микрофона…'
        speech.onstart = () => { if (recording === speech) { status.textContent = 'Слушаю…'; schedule() } }
        speech.onresult = event => {
          if (recording !== speech || !el.isConnected) return
          let interim = ''
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const result = event.results[i]
            if (result.isFinal) insert(el, result[0].transcript)
            else interim += result[0].transcript
          }
          status.textContent = interim || 'Слушаю…'
          schedule()
        }
        speech.onerror = event => {
          if (recording !== speech) return
          stop()
          status.textContent = event.error === 'not-allowed' ? 'Нет доступа к микрофону' : 'Ошибка диктовки: ' + event.error
          schedule()
        }
        speech.onend = () => {
          if (recording !== speech) return
          stop()
          button.disabled = false
          status.textContent = 'Остановлено'
          schedule()
        }
        try { speech.start() } catch {
          stop()
          status.textContent = 'Не удалось запустить микрофон'
        }
        schedule()
      })
      const observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true })
      window.addEventListener('resize', schedule)
      window.addEventListener('scroll', schedule, true)
      document.addEventListener('focusin', schedule)
      schedule()
      return () => {
        stop()
        observer.disconnect()
        if (frame) cancelAnimationFrame(frame)
        window.removeEventListener('resize', schedule)
        window.removeEventListener('scroll', schedule, true)
        document.removeEventListener('focusin', schedule)
        panel.remove()
      }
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

