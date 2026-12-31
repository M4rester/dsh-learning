/**
 * Инструменты обучения. Порядок фаз (проверка -> план -> прогноз -> проверка шага)
 * контролируется кодом: локальная модель получает ошибку, если пропускает этап.
 */
import { readdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ensureLessonsMigratedLocked } from './migration.js'
import * as store from './store.js'

export const name = 'learning-tools'
export const inject = ['tools', 'userQuestions']

const DONT_KNOW = 'Не знаю'
const RECOVERABLE_LAYOUT_CODES = new Set(Object.values(store.LAYOUT_ERROR_CODES))

// dsh допускает только required: true; необязательный параметр не содержит этого ключа.
const text = (description, required = true) => ({ type: 'string', description, ...required && { required: true } })
const list = (description, items) => ({ type: 'array', description, items, required: true })
const strings = (description) => list(description, { type: 'string' })

/**
 * Значение инструмента — строка `{ text, view }`: модель получает только text,
 * а view сохраняется в meta результата и рисуется карточкой в чате.
 */
function tool({ execute, ...definition }) {
  return defineTool({
    ...definition,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: JSON.parse(value).text }],
      presentationMeta: (_args, value) => JSON.parse(value).view,
    },
    async execute(args, exec) {
      const out = await execute(args, exec)
      return JSON.stringify(typeof out === 'string' ? { text: out, view: {} } : out)
    },
  })
}

const confidenceQuestion = (id) => ({
  id, header: 'Уверенность', question: 'Насколько вы уверены в ответе, %?',
})

const PERCENT = ['0', '25', '50', '75', '100']
const sureQuestion = (id) => ({
  id, header: 'Уверенность', question: 'Насколько вы уверены в ответе, %? Можно вписать своё число.',
  options: PERCENT.map(value => ({ label: `${value}%` })),
})

function percent(answer) {
  const custom = typeof answer?.custom === 'string' ? answer.custom.trim() : ''
  const selected = typeof answer?.selected?.[0] === 'string' ? answer.selected[0].trim() : ''
  const match = (custom || selected).match(/^(\d{1,3})\s*%?$/)
  if (!match) return null
  const numeric = Number(match[1])
  return numeric <= 100 ? numeric : null
}

function calibration(result, confidence) {
  if (confidence === null) return undefined
  if (result.startsWith('НЕВЕРНО') && confidence >= 75) return 'уверенная ошибка: вероятно, устойчивое заблуждение'
  if (result === 'верно' && confidence <= 50) return 'верно, но неуверенно: возможна догадка'
  return undefined
}

const chosenText = (answer) => answer?.custom ?? answer?.selected?.[0] ?? '(пропущено)'
const hasAnswer = (answer) => Boolean(typeof answer?.custom === 'string' ? answer.custom.trim() : '')
  || (Array.isArray(answer?.selected) && answer.selected.some(choice => typeof choice === 'string' && choice.trim()))

function options(correct, wrong) {
  const unique = [...new Set([correct, ...wrong].map(item => item.trim()).filter(Boolean))]
  if (unique.length < 3 || unique[0] !== correct.trim()) {
    throw new Error('Нужен непустой correct и минимум два отличающихся от него неверных варианта в wrong')
  }
  return [...store.shuffle(unique), DONT_KNOW].map(label => ({ label }))
}

function verdict(answer, correct) {
  if (answer?.custom) return `свой ответ (оцени сам): ${answer.custom}`
  const chosen = answer?.selected[0]
  if (chosen === undefined) return 'пропущено'
  if (chosen === DONT_KNOW) return 'не знает'
  return chosen === correct.trim() ? 'верно' : `НЕВЕРНО, выбрано: ${chosen}`
}

export function apply(ctx, config = {}) {
  const maxNodes = config.maxNodes ?? 12
  const dirName = config.dataDir ?? 'learning'

  const dirOf = (exec) => {
    const cwd = exec.agent?.session.header.cwd
    if (isAbsolute(dirName)) return dirName
    if (!cwd) throw new Error('У сессии нет рабочей папки: откройте папку проекта и начните новую сессию')
    return resolve(cwd, dirName)
  }

  const ask = async (exec, questions) => {
    const request = { questions, agent: exec.agent, signal: exec.signal }
    if (exec.callId && questions.every(q => typeof q.id === 'string' && q.id.startsWith('learn:'))) {
      request.wait = { callId: exec.callId }
    }
    const result = await ctx.userQuestions.ask(request)
    return new Map(result.answers.map(answer => [answer.id, answer]))
  }

  const free = (id, question, header) => ({ id, question, header })
  const said = (answers, id) => answers.get(id)?.custom ?? '(пусто)'

  const sessionIdOf = (exec) => {
    const id = exec.agent?.id
    return typeof id === 'string' && id !== '' ? id : undefined
  }

  const current = async (dir, exec) => {
    const lesson = await store.loadLessonForSession(dir, sessionIdOf(exec))
    if (!lesson) throw new Error('Урок не начат. Сначала вызови learn_start с topic и goal.')
    return lesson
  }

  // Прерванная миграция или потерянный индекс лечатся штатной миграцией; обычное чтение её не запускает.
  const isRecoverableLayoutError = (error) => RECOVERABLE_LAYOUT_CODES.has(error?.code)

  const recoverRead = async (dir, exec) => {
    try {
      return await current(dir, exec)
    } catch (error) {
      if (!isRecoverableLayoutError(error)) throw error
      await store.locked(dir, () => ensureLessonsMigratedLocked(dir))
      return await current(dir, exec)
    }
  }

  /** Изменяющее действие: сначала завершает отложенную миграцию под той же блокировкой. */
  const withMigrationLock = (dir, fn) => store.locked(dir, async () => {
    await ensureLessonsMigratedLocked(dir)
    return fn()
  })

  /** Проверяется ДО вопроса: иначе ученик отвечает, а результат отклоняется. */
  const open = async (dir, exec) => {
    const lesson = await recoverRead(dir, exec)
    if (lesson.saved) throw new Error('Урок уже сохранён. Для нового урока вызови learn_start с topic и goal.')
    return lesson
  }

  /** Читает урок заново после ответа человека и меняет его под блокировкой. */
  const update = (dir, exec, change) => withMigrationLock(dir, async () => {
    const lesson = await current(dir, exec)
    if (lesson.saved) throw new Error('Урок уже сохранён. Для нового урока используй learn_start с restart=true.')
    change(lesson)
    await store.saveLesson(dir, lesson)
    return lesson
  })

  const nodeOf = (lesson, id) => {
    if (!lesson.approved) throw new Error('План ещё не одобрен. Сначала learn_plan.')
    const node = lesson.nodes.find(item => item.id === id)
    if (!node) throw new Error(`Нет узла ${id}`)
    if (node.done) throw new Error(`Узел ${id} уже пройден`)
    const missing = node.needs.filter(need => !lesson.nodes.find(item => item.id === need).done)
    if (missing.length > 0) throw new Error(`Сначала пройди узлы: ${missing.join(', ')}`)
    return node
  }

  const status = (lesson) => JSON.stringify({
    id: lesson.id,
    topic: lesson.topic,
    goal: lesson.goal,
    probes: lesson.probes,
    approved: lesson.approved,
    nodes: lesson.nodes.map(n => ({ id: n.id, title: n.title, needs: n.needs, done: n.done, predicted: n.predicted, debt: n.debt, pending: Boolean(n.pending) })),
    recap: lesson.recap ?? null,
    saved: Boolean(lesson.saved),
  })

  const lessonsView = async (dir, sessionId) => {
    const [lessons, currentLesson] = await Promise.all([
      store.listLessons(dir),
      store.currentLessonId(dir, sessionId),
    ])
    if (lessons.length === 0) {
      let archiveEntries = []
      try {
        archiveEntries = await readdir(join(dir, 'archive'), { withFileTypes: true })
      } catch {
        // Нет archive/ — это просто пустая папка.
      }
      if (archiveEntries.some(entry => entry.isFile() && entry.name.endsWith('.json'))) {
        throw new Error('Найдены archive/*.json без learning/lesson.json. Восстановите корневой урок из резервной копии или перенесите archive вручную: 0.4.0 не может считать такие данные без активного урока.')
      }
    }
    return {
      current: currentLesson,
      lessons: lessons.map(({ id, topic, goal, saved, approved, nodesDone, nodesTotal }) =>
        ({ id, topic, goal, saved, approved, nodesDone, nodesTotal })),
    }
  }

  ctx.tools.register(tool({
    name: 'learn_lessons',
    description: 'Показать уроки рабочей папки и текущий урок этой сессии. select=<id> переключает текущий урок сессии. '
      + 'id бери только из списка learn_lessons, не придумывай его.',
    parameters: {
      select: text('id урока из списка, чтобы сделать его текущим для этой сессии', false),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      const sessionId = sessionIdOf(exec)
      if (args.select !== undefined && !store.isLessonId(args.select)) {
        throw new Error(`Недопустимый id урока: ${args.select}`)
      }
      if (args.select === undefined) return JSON.stringify(await lessonsView(dir, sessionId))
      if (!sessionId) throw new Error('У сессии нет идентификатора: выбрать урок можно только в сессии')
      return store.locked(dir, async () => {
        let legacyFallback = false
        try {
          const before = await store.currentLessonId(dir, sessionId)
          legacyFallback = args.select === store.LEGACY_LESSON_ID && before === store.LEGACY_LESSON_ID
        } catch {
          // Состояние индекса восстановит миграция; сопоставление legacy-id не нужно.
        }
        await ensureLessonsMigratedLocked(dir)
        const lessons = await store.listLessons(dir)
        let target = args.select
        if (!lessons.some(item => item.id === target)) {
          if (legacyFallback) target = await store.currentLessonId(dir, undefined)
          if (!target || !lessons.some(item => item.id === target)) throw new Error(`Урок ${args.select} не найден`)
        }
        await store.selectLessonForSession(dir, sessionId, target)
        return JSON.stringify({ selected: target, ...await lessonsView(dir, sessionId) })
      })
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_start',
    description: 'Начать урок или продолжить незаконченный. Без аргументов показывает текущий урок сессии. '
      + 'restart=true создаёт новый урок, не удаляя старый; старые уроки доступны через learn_lessons.',
    parameters: {
      topic: text('Тема урока', false),
      goal: text('Что ученик должен понимать в конце', false),
      restart: { type: 'boolean', description: 'true: начать новый урок, не удаляя старый' },
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      const sessionId = sessionIdOf(exec)
      return store.locked(dir, async () => {
        let old
        try {
          old = await store.loadLessonForSession(dir, sessionId)
        } catch (error) {
          if (!isRecoverableLayoutError(error)) throw error
          await ensureLessonsMigratedLocked(dir)
          old = await store.loadLessonForSession(dir, sessionId)
        }
        if (old && !args.restart && (!args.topic || args.topic === old.topic)) return `Текущий урок: ${status(old)}`
        if (!args.topic || !args.goal) {
          if (!old) return 'Урока нет. Передай topic и goal.'
          return `Есть другой урок: ${status(old)}. Для новой темы передай topic, goal и restart=true.`
        }
        if (old && !old.saved && !args.restart) return `Есть незаконченный урок: ${status(old)}. Спроси ученика; для замены restart=true.`
        await ensureLessonsMigratedLocked(dir)
        const lesson = { schemaVersion: 2, id: randomUUID(), topic: args.topic, goal: args.goal, probes: [], approved: false, nodes: [] }
        await store.createLesson(dir, lesson, { makeDefault: !sessionId, sessionId })
        return 'Урок создан. Теперь проверь предпосылки через learn_probe.'
      })
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_probe',
    description: 'Диагностика до объяснений: 1-3 вопроса с вариантами. Правильный ответ ученик видит только после ответа.',
    parameters: {
      questions: list('Вопросы, каждый проверяет одну предпосылку', {
        type: 'object',
        additionalProperties: false,
        properties: {
          skill: text('Точное название предпосылки, совпадающее с названием будущего узла'),
          question: text('Вопрос'),
          correct: text('Правильный вариант'),
          wrong: strings('2-3 правдоподобных неверных варианта'),
          explanation: text('Разбор для ученика: почему верен именно этот вариант'),
        },
      }),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      await open(dir, exec)
      const items = args.questions.slice(0, 3)
      if (items.length === 0) throw new Error('Нужен хотя бы один вопрос')
      const answers = await ask(exec, [
        ...items.flatMap((q, i) => [
          { id: `learn:answer:${i}`, header: 'Диагностика', question: q.question, options: options(q.correct, q.wrong) },
          confidenceQuestion(`learn:confidence:${i}`),
        ]),
        free('learn:thoughts', 'Как вы рассуждали? Пишите сырые мысли, сомнения, догадки.', 'Мысли'),
      ])
      const graded = items.map((q, i) => {
        const answer = answers.get(`learn:answer:${i}`)
        const result = verdict(answer, q.correct)
        const confidence = percent(answers.get(`learn:confidence:${i}`))
        return { q, result, confidence, answer: chosenText(answer), note: calibration(result, confidence) }
      })
      const stored = graded.map(({ q, result, confidence, note }) =>
        ({ skill: q.skill, result, confidence, note }))
      await update(dir, exec, lesson => lesson.probes.push(...stored))
      const thinking = said(answers, 'learn:thoughts')
      return {
        text: JSON.stringify({
          results: graded.map(({ q, result, confidence, answer, note }) =>
            ({ skill: q.skill, result, confidence, answer, note })),
          thinking,
        }),
        view: {
          items: graded.map(({ q, result, confidence, answer }) =>
            ({ question: q.question, answer, confidence, result, correct: q.correct, explanation: q.explanation })),
          thinking,
        },
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_plan',
    description: 'Показать дерево зависимостей. known=true учитывается только при подтверждённой диагностике с тем же названием.',
    parameters: {
      nodes: list('Узлы плана', {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: text('Короткий id, например n1'),
          title: text('Название идеи'),
          needs: strings('id узлов, без которых эту идею не понять'),
          known: { type: 'boolean', description: 'Ученик это уже знает', required: true },
        },
      }),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      const lesson = await open(dir, exec)
      if (lesson.probes.length === 0) throw new Error('Сначала диагностика: learn_probe')
      if (args.nodes.length === 0 || args.nodes.length > maxNodes) throw new Error(`В плане должно быть от 1 до ${maxNodes} узлов`)
      const order = store.planOrder(args.nodes)
      const nodes = store.mergeProgress(lesson.nodes, order.map(id => args.nodes.find(node => node.id === id)), lesson.probes)
      const detail = nodes.map((n, i) => `${i + 1}. ${n.done ? '(уже знаете) ' : ''}${n.title}`).join('\n')
      const answers = await ask(exec, [{
        id: 'plan', header: 'План', question: `Идём по этому плану?\n\n${detail}`,
        options: [{ label: 'Начинаем' }, { label: 'Нужно поправить' }],
      }])
      const answer = answers.get('plan')
      const approved = !answer?.custom && answer?.selected[0] === 'Начинаем'
      await update(dir, exec, state => Object.assign(state, { nodes, approved, recap: null }))
      const view = { items: [{ question: detail, answer: chosenText(answer) }] }
      if (!approved) return { text: `План не одобрен. Замечание ученика: ${answer?.custom ?? 'спроси, что изменить'}`, view }
      return { text: `План одобрен. Порядок: ${nodes.filter(n => !n.done).map(n => n.id).join(', ') || 'всё уже известно'}`, view }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_predict',
    description: 'ДО объяснения узла попросить ученика предсказать ответ своими словами.',
    parameters: { node: text('id узла'), question: text('Вопрос-прогноз, не содержащий ответа') },
    async execute(args, exec) {
      const dir = dirOf(exec)
      nodeOf(await open(dir, exec), args.node)
      const answers = await ask(exec, [
        free('learn:answer', args.question, 'Предположите'),
        confidenceQuestion('learn:confidence'),
      ])
      const prediction = said(answers, 'learn:answer')
      const confidence = percent(answers.get('learn:confidence'))
      await update(dir, exec, lesson => { nodeOf(lesson, args.node).predicted = true })
      return {
        text: `Прогноз ученика: ${prediction}\nУверенность, %: ${confidence}\nОткрой объяснение разбором этого прогноза (что верно, что нет), объясни ровно один шаг, затем learn_check.`,
        view: { items: [{ question: args.question, answer: prediction, confidence }] },
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_check',
    description: 'После объяснения проверить, что шаг понят. Нужен новый пример. После ошибки узел закрывается '
      + 'только двумя верными ответами, один из них с goal_check=true.',
    parameters: {
      node: text('id узла'),
      question: text('Вопрос на применение идеи'),
      correct: text('Правильный вариант'),
      wrong: strings('2-3 неверных варианта, каждый отражает конкретное заблуждение'),
      explanation: text('Разбор для ученика: почему верен именно этот вариант'),
      goal_check: { type: 'boolean', required: true, description: 'true: вопрос проверяет всю идею из названия узла, а не подшаг' },
      reexplanation: text('Обязательно после ошибки: новое объяснение другим способом, ученик увидит его перед вопросом', false),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      const before = nodeOf(await open(dir, exec), args.node)
      if (!before.predicted) throw new Error('Сначала learn_predict для этого узла')
      if (before.pending) throw new Error('Сначала оцени свободный ответ через learn_assess')
      store.assertCanCheck(before, args)
      const header = args.goal_check ? 'Проверка цели' : 'Проверка'
      const question = args.reexplanation ? `${args.reexplanation}\n\n${args.question}` : args.question
      const answers = await ask(exec, [
        { id: 'learn:answer', header, question, options: options(args.correct, args.wrong) },
        confidenceQuestion('learn:confidence'),
        free('learn:thoughts', 'Почему так? Напишите ход мысли.', 'Мысли'),
      ])
      const answer = answers.get('learn:answer')
      if (!hasAnswer(answer)) {
        return {
          text: JSON.stringify({
            result: 'пропущено', skipped: true,
            next: 'Ученик пропустил вопрос — это не ошибка, прогресс шага не изменён. Задай новый вопрос через learn_check.',
          }),
          view: { items: [{ question, answer: '(пропущено)', result: 'пропущено' }], status: 'Вопрос пропущен' },
        }
      }
      const result = verdict(answer, args.correct)
      const confidence = percent(answers.get('learn:confidence'))
      const thinking = said(answers, 'learn:thoughts')
      if (answer?.custom?.trim()) {
        await update(dir, exec, state => {
          const node = nodeOf(state, args.node)
          if (node.pending) throw new Error('Сначала оцени предыдущий ответ')
          store.assertCanCheck(node, args)
          node.pending = { args, answer: answer.custom, confidence }
        })
        return {
          text: `Свободный ответ: ${answer.custom}\nУверенность, %: ${confidence}\nМысли: ${thinking}\nОцени смысл относительно «${args.correct}» и объяснения «${args.explanation}» через learn_assess. Не требуй дословного совпадения.`,
          view: { items: [{ question, answer: answer.custom, confidence }], thinking, status: 'Ожидает оценки' },
        }
      }
      const lesson = await update(dir, exec, state => {
        const node = nodeOf(state, args.node)
        store.assertCanCheck(node, args)
        store.applyCheck(node, args, result === 'верно')
      })
      const node = lesson.nodes.find(n => n.id === args.node)
      const left = lesson.nodes.filter(n => !n.done).map(n => n.id)
      let next
      if (node.done) {
        next = left.length > 0 ? `Узел пройден. Осталось: ${left.join(', ')}` : 'Все узлы пройдены. Теперь learn_recap.'
      } else if (node.needsReexplain) {
        next = 'Узел НЕ пройден. Найди ошибку в рассуждении. Следующий learn_check: с reexplanation (объясни иначе) и новым вопросом.'
      } else {
        next = `Верно, но узел ещё не закрыт: нужно ещё верных ответов: ${node.debt}.`
          + (node.needGoal ? ` Следующий вопрос с goal_check=true проверяет идею целиком: «${node.title}».` : '')
      }
      return {
        text: JSON.stringify({
          result, answer: chosenText(answer), confidence, note: calibration(result, confidence), thinking, next,
        }),
        view: {
          items: [{ question, answer: chosenText(answer), confidence, result, correct: args.correct, explanation: args.explanation }],
          thinking,
          status: node.done ? 'Шаг пройден' : 'Шаг пока не пройден',
        },
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_assess',
    description: 'Оцени смысл свободного ответа после learn_check. Учитывай равнозначные формулировки и ошибки.',
    parameters: {
      node: text('id узла'),
      correct: { type: 'boolean', required: true, description: 'Ответ содержательно верен' },
      feedback: text('Разбор ответа для ученика'),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      let confidence = null
      const lesson = await update(dir, exec, state => {
        const node = nodeOf(state, args.node)
        if (!node.pending) throw new Error('Нет свободного ответа для оценки')
        store.assertCanCheck(node, node.pending.args)
        confidence = node.pending.confidence ?? null
        store.applyCheck(node, node.pending.args, args.correct)
        node.pending = null
      })
      const node = lesson.nodes.find(n => n.id === args.node)
      return {
        text: JSON.stringify({ result: args.correct ? 'верно' : 'НЕВЕРНО', done: node.done, confidence,
          next: node.needsReexplain ? 'Объясни иначе перед новой проверкой' : node.done ? 'Переходи к следующему узлу или learn_recap' : 'Проверь цель новым вопросом' }),
        view: { items: [{ question: 'Разбор свободного ответа', result: args.correct ? 'верно' : 'НЕВЕРНО', explanation: args.feedback }], status: node.done ? 'Шаг пройден' : 'Шаг пока не пройден' },
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_recap',
    description: 'Когда все узлы пройдены: ученик объясняет всю цепочку своими словами. Без этого learn_save не работает.',
    parameters: {},
    async execute(_args, exec) {
      const dir = dirOf(exec)
      const lesson = await recoverRead(dir, exec)
      store.assertAllDone(lesson)
      const question = `Объясните своими словами, без подсказок: ${lesson.goal}`
      const answers = await ask(exec, [free('learn:answer', question, 'Своими словами'), sureQuestion('learn:confidence')])
      const recap = said(answers, 'learn:answer')
      const confidence = percent(answers.get('learn:confidence'))
      const view = { items: [{ question, answer: recap, confidence }] }
      if (recap.length < 30 || /^не знаю/i.test(recap.trim())) {
        await update(dir, exec, state => { state.recap = null })
        return { text: 'Объяснения по сути нет. Помоги наводящим вопросом и вызови learn_recap снова.', view }
      }
      await update(dir, exec, state => { state.recap = recap })
      return {
        text: `Объяснение ученика: ${recap}\nУверенность: ${confidence}\nСверь с целью строго: нет ли пропущенного звена или неверного утверждения. Затем обязательно learn_save: recap_correct=true с цитатами в coverage или recap_correct=false. Не принимай объяснение из чата: для новой попытки вызови learn_recap.`,
        view,
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_save',
    description: 'Оценить объяснение из learn_recap и, если оно верно, записать знания в граф.',
    parameters: {
      recap_correct: { type: 'boolean', required: true, description: 'Объяснение ученика полно и без ошибок' },
      feedback: text('Разбор объяснения для ученика: что верно, чего не хватает'),
      propositions: list('Отдельные самостоятельные утверждения', {
        type: 'object',
        additionalProperties: false,
        properties: { id: text('Временный id, например a'), text: text('Одно утверждение, понятное без контекста'), node: text('id пройденного узла, из которого следует утверждение') },
      }),
      coverage: list('При recap_correct=true: по цитате из объяснения ученика на каждый разобранный узел; иначе пустой список', {
        type: 'object',
        additionalProperties: false,
        properties: { node: text('id узла'), quote: text('Дословный фрагмент ответа из learn_recap, раскрывающий идею узла') },
      }),
      chains: list('Какие посылки вместе дают какой вывод', {
        type: 'object',
        additionalProperties: false,
        properties: {
          premises: strings('id посылок: временные или уже существующие p1, p2...'),
          conclusion: text('id вывода'),
        },
      }),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      return withMigrationLock(dir, async () => {
        const lesson = await current(dir, exec)
        if (lesson.saved) return { text: JSON.stringify(lesson.saved), view: { status: 'Уже сохранено' } }
        store.assertAllDone(lesson)
        if (!lesson.recap) throw new Error('Сначала learn_recap: ученик должен объяснить своими словами')
        const items = [{ question: 'Разбор вашего объяснения', explanation: args.feedback }]
        if (!args.recap_correct) {
          const goal = store.reopenGoal(lesson)
          await store.saveLesson(dir, lesson)
          return {
            text: `Не сохранено. Узел ${goal.id} снова открыт: learn_check с reexplanation, затем learn_recap.`,
            view: { items, status: 'Пока не сохранено' },
          }
        }
        store.assertCovered(lesson, args.coverage)
        if (!args.propositions.length || args.propositions.some(p => !lesson.nodes.some(n => n.id === p.node && n.done))) {
          throw new Error('Каждое утверждение должно ссылаться на пройденный узел через node')
        }
        lesson.id ??= randomUUID()
        await store.saveLesson(dir, lesson)
        const saved = await store.addToGraph(dir, args.propositions.map(p => ({ ...p, source: { lesson: lesson.id, node: p.node } })), args.chains)
        await store.recordSources(dir, lesson.id, args.propositions, saved.saved)
        lesson.saved = saved
        await store.saveLesson(dir, lesson)
        return { text: JSON.stringify(saved), view: { items, status: 'Сохранено в граф знаний' } }
      })
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_graph',
    description: 'Прочитать граф знаний. Без query: сначала то, что меньше всего тренировали.',
    parameters: { query: text('Слова для поиска', false) },
    async execute(args, exec) {
      const dir = dirOf(exec)
      const rows = await store.readLines(dir, 'propositions.jsonl')
      const chains = await store.readLines(dir, 'chains.jsonl')
      if (rows.length > 0) await store.locked(dir, () => store.renderGraph(dir, rows, chains))
      const practice = await store.readLines(dir, 'practice.jsonl')
      const schedule = store.reviewSchedule(practice)
      const count = (id) => practice.filter(item => Array.isArray(item?.targets) && item.targets.includes(id)).length
      const words = args.query ? store.normalize(args.query).split(' ') : []
      const found = rows
        .filter(row => words.length === 0 || words.some(word => store.normalize(row.text).includes(word)))
        .map(row => ({ ...row, practiced: count(row.id), review: schedule[row.id] ?? null }))
        .sort((a, b) => (a.review?.due ?? '').localeCompare(b.review?.due ?? '') || a.practiced - b.practiced)
        .slice(0, 25)
      const ids = new Set(found.map(row => row.id))
      const links = chains.filter(c => ids.has(c.conclusion) || c.premises.some(p => ids.has(p))).slice(0, 40)
      return JSON.stringify({ total: rows.length, propositions: found, chains: links })
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_problem',
    description: 'Практика: дать задачу и получить решение с ходом мысли. Не называй в условии нужную идею. '
      + 'Чтобы подсказать, вызови снова с тем же условием и коротким hint.',
    parameters: { problem: text('Условие задачи'), hint: text('Минимальная подсказка, не решение', false),
      attempt: text('id предыдущей попытки при подсказке', false) },
    async execute(args, exec) {
      const dir = dirOf(exec)
      if (args.hint && !args.attempt) throw new Error('Для подсказки передай attempt из предыдущего learn_problem')
      const attempt = args.attempt ?? randomUUID()
      const events = await store.readLines(dir, 'attempts.jsonl')
      const previous = events.filter(e => e.attempt === attempt)
      if (args.attempt && (!previous.length || previous[0].problem !== args.problem || !args.hint)) {
        throw new Error('Для продолжения нужны исходное условие, attempt и hint')
      }
      if ((await store.readLines(dir, 'practice.jsonl')).some(e => e.attempt === attempt)) throw new Error('Попытка уже оценена')
      const question = args.hint ? `${args.problem}\n\nПодсказка: ${args.hint}` : args.problem
      const answers = await ask(exec, [free('learn:answer', question, 'Задача'), sureQuestion('learn:confidence')])
      const confidence = percent(answers.get('learn:confidence'))
      await withMigrationLock(dir, async () => {
        if ((await store.readLines(dir, 'practice.jsonl')).some(e => e.attempt === attempt)) throw new Error('Попытка уже оценена')
        const lesson = await store.loadLessonForSession(dir, sessionIdOf(exec))
        const lessonId = previous[0]?.lesson ?? lesson?.id
        await store.appendLine(dir, 'attempts.jsonl', {
          attempt, problem: args.problem, hint: Boolean(args.hint), answered: Boolean(answers.get('learn:answer')?.custom?.trim()), confidence, at: new Date().toISOString(),
          ...(lessonId && { lesson: lessonId }),
        })
      })
      return {
        text: `attempt: ${attempt}\nРешение и мысли ученика: ${said(answers, 'learn:answer')}\nУверенность, %: ${confidence}`,
        view: { items: [{ question, answer: said(answers, 'learn:answer'), confidence }] },
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_grade',
    description: 'После разбора задачи записать результат практики.',
    parameters: {
      attempt: text('id попытки из learn_problem'),
      targets: strings('id утверждений, которые требовала задача (p1, p2...)'),
      cue: text('По каким признакам нужно было вспомнить идею'),
      solved: { type: 'boolean', description: 'Решил ли ученик', required: true },
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      return withMigrationLock(dir, async () => {
        const known = new Set((await store.readLines(dir, 'propositions.jsonl')).map(row => row.id))
        const unknown = args.targets.filter(id => !known.has(id))
        if (!args.targets.length || unknown.length > 0) throw new Error(`Нужны существующие утверждения: ${unknown.join(', ')}. Посмотри learn_graph.`)
        const events = (await store.readLines(dir, 'attempts.jsonl')).filter(e => e.attempt === args.attempt)
        if (!events.length) throw new Error('Сначала learn_problem')
        if (args.solved && events.at(-1).answered === false) throw new Error('Без ответа нельзя отметить задачу решённой')
        const practice = await store.readLines(dir, 'practice.jsonl')
        if (practice.some(e => e?.attempt === args.attempt)) return 'Попытка уже записана.'
        const currentLesson = await store.loadLessonForSession(dir, sessionIdOf(exec))
        const lessonId = events.at(-1).lesson ?? currentLesson?.id
        const entry = { at: new Date().toISOString(), ...args, targets: [...new Set(args.targets)],
          hints: events.filter(e => e.hint).length, confidence: events.at(-1).confidence,
          ...(lessonId && { lesson: lessonId }) }
        await store.appendLine(dir, 'practice.jsonl', entry)
        return JSON.stringify({ saved: true, review: store.reviewSchedule([...practice, entry]) })
      })
    },
  }))
}
