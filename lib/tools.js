/**
 * Инструменты обучения. Порядок фаз (проверка -> план -> прогноз -> проверка шага)
 * контролируется кодом: локальная модель получает ошибку, если пропускает этап.
 */
import { isAbsolute, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import * as store from './store.js'

export const name = 'learning-tools'
export const inject = ['tools', 'userQuestions']

const DONT_KNOW = 'Не знаю'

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

const PERCENT = ['0', '25', '50', '75', '100']

const sureQuestion = (id) => ({
  id, header: 'Уверенность', question: 'Насколько вы уверены в ответе, %? Можно вписать своё число.',
  options: PERCENT.map(value => ({ label: `${value}%` })),
})

function percent(answer) {
  const match = (answer?.custom ?? answer?.selected[0] ?? '').match(/\d+/)
  return match ? Math.min(100, Number(match[0])) : null
}

function calibration(result, confidence) {
  if (confidence === null) return undefined
  if (result.startsWith('НЕВЕРНО') && confidence >= 75) return 'уверенная ошибка: вероятно, устойчивое заблуждение'
  if (result === 'верно' && confidence <= 50) return 'верно, но неуверенно: возможна догадка'
  return undefined
}

const chosenText = (answer) => answer?.custom ?? answer?.selected[0] ?? '(пропущено)'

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
    const result = await ctx.userQuestions.ask({ questions, agent: exec.agent, signal: exec.signal })
    return new Map(result.answers.map(answer => [answer.id, answer]))
  }

  const free = (id, question, header) => ({ id, question, header })
  const said = (answers, id) => answers.get(id)?.custom ?? '(пусто)'

  const current = async (dir) => {
    const lesson = await store.loadLesson(dir)
    if (!lesson) throw new Error('Урок не начат. Сначала вызови learn_start с topic и goal.')
    return lesson
  }

  /** Читает урок заново после ответа человека и меняет его под блокировкой. */
  const update = (dir, change) => store.locked(dir, async () => {
    const lesson = await current(dir)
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
    topic: lesson.topic,
    goal: lesson.goal,
    probes: lesson.probes,
    approved: lesson.approved,
    nodes: lesson.nodes.map(n => ({ id: n.id, title: n.title, needs: n.needs, done: n.done, predicted: n.predicted, debt: n.debt })),
    recap: lesson.recap ?? null,
  })

  ctx.tools.register(tool({
    name: 'learn_start',
    description: 'Начать урок или продолжить незаконченный. Без аргументов показывает состояние текущего урока.',
    parameters: {
      topic: text('Тема урока', false),
      goal: text('Что ученик должен понимать в конце', false),
      restart: { type: 'boolean', description: 'true: отправить старый урок в архив и начать новый' },
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      return store.locked(dir, async () => {
        const old = await store.loadLesson(dir)
        if (old && !args.restart && (!args.topic || args.topic === old.topic)) return `Текущий урок: ${status(old)}`
        if (!args.topic || !args.goal) {
          if (!old) return 'Урока нет. Передай topic и goal.'
          return `Есть другой урок: ${status(old)}. Для новой темы передай topic, goal и restart=true.`
        }
        if (old && !args.restart) return `Есть незаконченный урок: ${status(old)}. Спроси ученика; для замены restart=true.`
        if (old) await store.archiveLesson(dir)
        const lesson = { topic: args.topic, goal: args.goal, probes: [], approved: false, nodes: [] }
        await store.saveLesson(dir, lesson)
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
          skill: text('Какая предпосылка проверяется'),
          question: text('Вопрос'),
          correct: text('Правильный вариант'),
          wrong: strings('2-3 правдоподобных неверных варианта'),
          explanation: text('Разбор для ученика: почему верен именно этот вариант'),
        },
      }),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      await current(dir)
      const items = args.questions.slice(0, 3)
      if (items.length === 0) throw new Error('Нужен хотя бы один вопрос')
      const answers = await ask(exec, [
        ...items.flatMap((q, i) => [
          { id: `q${i}`, header: 'Диагностика', question: q.question, options: options(q.correct, q.wrong) },
          sureQuestion(`s${i}`),
        ]),
        free('think', 'Как вы рассуждали? Пишите сырые мысли, сомнения, догадки.', 'Мысли'),
      ])
      const graded = items.map((q, i) => {
        const result = verdict(answers.get(`q${i}`), q.correct)
        const confidence = percent(answers.get(`s${i}`))
        return { q, result, confidence, answer: chosenText(answers.get(`q${i}`)) }
      })
      const results = graded.map(({ q, result, confidence }) =>
        ({ skill: q.skill, result, confidence, note: calibration(result, confidence) }))
      await update(dir, lesson => lesson.probes.push(...results))
      return {
        text: JSON.stringify({ results, thinking: said(answers, 'think') }),
        view: {
          items: graded.map(({ q, result, confidence, answer }) =>
            ({ question: q.question, answer, confidence, result, correct: q.correct, explanation: q.explanation })),
          thinking: said(answers, 'think'),
        },
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_plan',
    description: 'Показать ученику дерево зависимостей урока на одобрение. Уже известное помечай known=true.',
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
      const lesson = await current(dir)
      if (lesson.probes.length === 0) throw new Error('Сначала диагностика: learn_probe')
      if (args.nodes.length === 0 || args.nodes.length > maxNodes) throw new Error(`В плане должно быть от 1 до ${maxNodes} узлов`)
      const order = store.planOrder(args.nodes)
      const nodes = store.mergeProgress(lesson.nodes, order.map(id => args.nodes.find(node => node.id === id)))
      const detail = nodes.map((n, i) => `${i + 1}. ${n.done ? '(уже знаете) ' : ''}${n.title}`).join('\n')
      const answers = await ask(exec, [{
        id: 'plan', header: 'План', question: `Идём по этому плану?\n\n${detail}`,
        options: [{ label: 'Начинаем' }, { label: 'Нужно поправить' }],
      }])
      const answer = answers.get('plan')
      const approved = !answer?.custom && answer?.selected[0] === 'Начинаем'
      await update(dir, state => Object.assign(state, { nodes, approved, recap: null }))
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
      nodeOf(await current(dir), args.node)
      const answers = await ask(exec, [free('p', args.question, 'Предположите')])
      await update(dir, lesson => { nodeOf(lesson, args.node).predicted = true })
      return {
        text: `Прогноз ученика: ${said(answers, 'p')}\nОткрой объяснение разбором этого прогноза (что верно, что нет), объясни ровно один шаг, затем learn_check.`,
        view: { items: [{ question: args.question, answer: said(answers, 'p') }] },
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
      const before = nodeOf(await current(dir), args.node)
      if (!before.predicted) throw new Error('Сначала learn_predict для этого узла')
      store.assertCanCheck(before, args)
      const header = args.goal_check ? 'Проверка цели' : 'Проверка'
      const question = args.reexplanation ? `${args.reexplanation}\n\n${args.question}` : args.question
      const answers = await ask(exec, [
        { id: 'c', header, question, options: options(args.correct, args.wrong) },
        sureQuestion('s'),
        free('think', 'Почему так? Напишите ход мысли.', 'Мысли'),
      ])
      const result = verdict(answers.get('c'), args.correct)
      const confidence = percent(answers.get('s'))
      const lesson = await update(dir, state => store.applyCheck(nodeOf(state, args.node), args, result === 'верно'))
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
        text: JSON.stringify({ result, confidence, note: calibration(result, confidence), thinking: said(answers, 'think'), next }),
        view: {
          items: [{ question, answer: chosenText(answers.get('c')), confidence, result, correct: args.correct, explanation: args.explanation }],
          thinking: said(answers, 'think'),
          status: node.done ? 'Шаг пройден' : 'Шаг пока не пройден',
        },
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_recap',
    description: 'Когда все узлы пройдены: ученик объясняет всю цепочку своими словами. Без этого learn_save не работает.',
    parameters: {},
    async execute(_args, exec) {
      const dir = dirOf(exec)
      const lesson = await current(dir)
      store.assertAllDone(lesson)
      const question = `Объясните своими словами, без подсказок: ${lesson.goal}`
      const answers = await ask(exec, [free('r', question, 'Своими словами'), sureQuestion('s')])
      const recap = said(answers, 'r')
      const confidence = percent(answers.get('s'))
      const view = { items: [{ question, answer: recap, confidence }] }
      if (recap.length < 30 || /^не знаю/i.test(recap.trim())) {
        return { text: 'Объяснения по сути нет. Помоги наводящим вопросом и вызови learn_recap снова.', view }
      }
      await update(dir, state => { state.recap = recap })
      return {
        text: `Объяснение ученика: ${recap}\nУверенность: ${confidence}\nСверь с целью строго: нет ли пропущенного звена или неверного утверждения. Затем learn_save с recap_correct.`,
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
        properties: { id: text('Временный id, например a'), text: text('Одно утверждение, понятное без контекста') },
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
      return store.locked(dir, async () => {
        const lesson = await current(dir)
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
        const saved = await store.addToGraph(dir, args.propositions, args.chains)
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
      const count = (id) => practice.filter(item => item.targets.includes(id)).length
      const words = args.query ? store.normalize(args.query).split(' ') : []
      const found = rows
        .filter(row => words.length === 0 || words.some(word => store.normalize(row.text).includes(word)))
        .map(row => ({ ...row, practiced: count(row.id) }))
        .sort((a, b) => a.practiced - b.practiced)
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
    parameters: { problem: text('Условие задачи'), hint: text('Минимальная подсказка, не решение', false) },
    async execute(args, exec) {
      dirOf(exec)
      const question = args.hint ? `${args.problem}\n\nПодсказка: ${args.hint}` : args.problem
      const answers = await ask(exec, [free('a', question, 'Задача'), sureQuestion('s')])
      const confidence = percent(answers.get('s'))
      return {
        text: `Решение и мысли ученика: ${said(answers, 'a')}\nУверенность, %: ${confidence}`,
        view: { items: [{ question, answer: said(answers, 'a'), confidence }] },
      }
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_grade',
    description: 'После разбора задачи записать результат практики.',
    parameters: {
      targets: strings('id утверждений, которые требовала задача (p1, p2...)'),
      cue: text('По каким признакам нужно было вспомнить идею'),
      solved: { type: 'boolean', description: 'Решил ли ученик', required: true },
      hints: { type: 'integer', description: 'Сколько подсказок понадобилось', required: true },
      confidence: { type: 'integer', description: 'Уверенность ученика в процентах из learn_problem' },
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      return store.locked(dir, async () => {
        const known = new Set((await store.readLines(dir, 'propositions.jsonl')).map(row => row.id))
        const unknown = args.targets.filter(id => !known.has(id))
        if (unknown.length > 0) throw new Error(`Нет таких утверждений: ${unknown.join(', ')}. Посмотри learn_graph.`)
        await store.appendLine(dir, 'practice.jsonl', { at: new Date().toISOString(), ...args })
        return 'Записано.'
      })
    },
  }))
}
