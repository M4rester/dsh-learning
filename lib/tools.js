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

/** Все инструменты возвращают строку: так модели проще читать результат. */
function tool(definition) {
  return defineTool({
    ...definition,
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  })
}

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
    nodes: lesson.nodes.map(n => ({ id: n.id, title: n.title, needs: n.needs, done: n.done, predicted: n.predicted })),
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
    description: 'Диагностика до объяснений: 1-3 вопроса с вариантами. Правильный ответ ученик не видит.',
    parameters: {
      questions: list('Вопросы, каждый проверяет одну предпосылку', {
        type: 'object',
        additionalProperties: false,
        properties: {
          skill: text('Какая предпосылка проверяется'),
          question: text('Вопрос'),
          correct: text('Правильный вариант'),
          wrong: strings('2-3 правдоподобных неверных варианта'),
        },
      }),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      await current(dir)
      const items = args.questions.slice(0, 3)
      if (items.length === 0) throw new Error('Нужен хотя бы один вопрос')
      const answers = await ask(exec, [
        ...items.map((q, i) => ({ id: `q${i}`, header: 'Проверка', question: q.question, options: options(q.correct, q.wrong) })),
        free('think', 'Как вы рассуждали? Пишите сырые мысли, сомнения, догадки.', 'Мысли'),
      ])
      const results = items.map((q, i) => ({ skill: q.skill, result: verdict(answers.get(`q${i}`), q.correct) }))
      await update(dir, lesson => lesson.probes.push(...results))
      return JSON.stringify({ results, thinking: said(answers, 'think') })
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
      const nodes = order.map(id => args.nodes.find(node => node.id === id))
        .map(node => ({ id: node.id, title: node.title, needs: node.needs, done: node.known, predicted: false }))
      const detail = nodes.map((n, i) => `${i + 1}. ${n.done ? '(уже знаете) ' : ''}${n.title}`).join('\n')
      const answers = await ask(exec, [{
        id: 'plan', header: 'План', question: `Идём по этому плану?\n\n${detail}`,
        options: [{ label: 'Начинаем' }, { label: 'Нужно поправить' }],
      }])
      const answer = answers.get('plan')
      const approved = !answer?.custom && answer?.selected[0] === 'Начинаем'
      await update(dir, state => Object.assign(state, { nodes, approved }))
      if (!approved) return `План не одобрен. Замечание ученика: ${answer?.custom ?? 'спроси, что изменить'}`
      return `План одобрен. Порядок: ${nodes.filter(n => !n.done).map(n => n.id).join(', ') || 'всё уже известно'}`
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
      return `Прогноз ученика: ${said(answers, 'p')}\nТеперь объясни ровно один шаг обычным текстом, затем learn_check.`
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_check',
    description: 'После объяснения проверить, что шаг понят. Нужен новый пример, а не повтор твоих слов.',
    parameters: {
      node: text('id узла'),
      question: text('Вопрос на применение идеи'),
      correct: text('Правильный вариант'),
      wrong: strings('2-3 неверных варианта, каждый отражает конкретное заблуждение'),
    },
    async execute(args, exec) {
      const dir = dirOf(exec)
      if (!nodeOf(await current(dir), args.node).predicted) throw new Error('Сначала learn_predict для этого узла')
      const answers = await ask(exec, [
        { id: 'c', header: 'Проверка', question: args.question, options: options(args.correct, args.wrong) },
        free('think', 'Почему так? Напишите ход мысли.', 'Мысли'),
      ])
      const result = verdict(answers.get('c'), args.correct)
      const passed = result === 'верно'
      const lesson = await update(dir, state => { if (passed) nodeOf(state, args.node).done = true })
      const left = lesson.nodes.filter(n => !n.done).map(n => n.id)
      const next = !passed
        ? 'Узел НЕ пройден: найди ошибку в рассуждении, объясни иначе и задай другой вопрос через learn_check.'
        : left.length > 0 ? `Узел пройден. Осталось: ${left.join(', ')}` : 'Все узлы пройдены. Сохрани знания через learn_save.'
      return JSON.stringify({ result, thinking: said(answers, 'think'), next })
    },
  }))

  ctx.tools.register(tool({
    name: 'learn_save',
    description: 'Записать понятые утверждения и цепочки рассуждений в постоянный граф знаний.',
    parameters: {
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
      return store.locked(dir, async () => JSON.stringify(await store.addToGraph(dir, args.propositions, args.chains)))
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
      const answers = await ask(exec, [free('a', question, 'Задача')])
      return `Решение и мысли ученика: ${said(answers, 'a')}`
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
