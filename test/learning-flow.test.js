import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readLines, loadLesson, nextReview } from '../lib/store.js'

// Подменяется только регистрация SDK. Сами инструменты и файловое хранилище настоящие.
const source = (await readFile(new URL('../lib/tools.js', import.meta.url), 'utf8'))
  .replace("'@deepseek-ai/dsh-tools'", "'data:text/javascript,export const defineTool = x => x'")
  .replace("'./store.js'", JSON.stringify(new URL('../lib/store.js', import.meta.url).href))
const { apply } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))

test('полный урок, свободный ответ, восстановление после ошибки и повторное сохранение', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-learning-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const tools = new Map()
  let replies = []
  apply({
    tools: { register: tool => tools.set(tool.name, tool) },
    userQuestions: { ask: async ({ questions }) => {
      assert.equal(questions.length, replies.length)
      return { answers: questions.map((q, i) => ({
        id: q.id, selected: Array.isArray(replies[i]) ? replies[i] : [],
        ...(typeof replies[i] === 'string' && { custom: replies[i] }),
      })) }
    } },
  })
  const exec = { agent: { session: { header: { cwd } } } }
  const call = async (name, args = {}, answers = []) => {
    replies = answers
    return JSON.parse(await tools.get(name).execute(args, exec))
  }
  const dir = join(cwd, 'learning')
  await call('learn_start', { topic: 'Дроби', goal: 'Складывать дроби' })
  await call('learn_probe', { questions: [{
    skill: 'Общий знаменатель', question: 'Что такое знаменатель?', correct: 'Число частей',
    wrong: ['Числитель', 'Сумма'], explanation: 'Он задаёт число частей.',
  }] }, [['Числитель'], ['75%'], 'Я спутал числа'])
  const plan = { nodes: [{ id: 'n1', title: 'Общий знаменатель', needs: [], known: true }] }
  await call('learn_plan', plan, [['Начинаем']])
  assert.equal((await loadLesson(dir)).nodes[0].done, false)
  await assert.rejects(call('learn_check', {}), /learn_predict|undefined/)
  await call('learn_predict', { node: 'n1', question: 'Как сложить дроби?' }, ['Сложить всё'])
  const check = { node: 'n1', question: 'Что сначала?', correct: 'Привести к общему знаменателю',
    wrong: ['Сложить знаменатели', 'Перемножить числители'], explanation: 'Нужны одинаковые части.', goal_check: false }
  await call('learn_check', check, [['Сложить знаменатели'], ['75%'], 'Так проще'])
  await assert.rejects(call('learn_check', check), /вопрос уже был/)
  const again = 'Представьте две пиццы разного размера, разрезанные на разные доли. Сначала выразим обе доли в одинаковых кусочках.'
  await call('learn_check', { ...check, question: 'Как подготовить половину и треть?', reexplanation: again },
    ['Найти одинаковые доли', ['50%'], 'Сравню доли'])
  await call('learn_assess', { node: 'n1', correct: true, feedback: 'Смысл верен.' })
  assert.equal((await loadLesson(dir)).nodes[0].done, false)
  await call('learn_check', { ...check, question: 'Как сложить 1/2 и 1/3?', goal_check: true },
    [['Привести к общему знаменателю'], ['100%'], 'Сначала одинаковые части'])
  assert.equal((await loadLesson(dir)).nodes[0].done, true)
  await call('learn_recap', {}, ['Привожу дроби к общему знаменателю и складываю числители, сохраняя знаменатель.', ['75%']])
  const save = { recap_correct: true, feedback: 'Верно.', coverage: [{ node: 'n1', quote: 'Привожу дроби к общему знаменателю' }], propositions: [
    { id: 'a', text: 'Для сложения дробей нужен общий знаменатель.', node: 'n1' },
  ], chains: [] }
  await call('learn_save', save)
  await call('learn_save', save)
  assert.equal((await readLines(dir, 'propositions.jsonl')).length, 1)
  assert.equal((await readLines(dir, 'sources.jsonl')).length, 1)
  await assert.rejects(call('learn_plan', plan, [['Начинаем']]), /уже сохранён/)
  const problem = await call('learn_problem', { problem: 'Сложите 1/3 и 1/6' }, ['1/2', ['75%']])
  const attempt = /attempt: ([\w-]+)/.exec(problem.text)[1]
  const grade = { attempt, targets: ['p1'], cue: 'Разные знаменатели', solved: true }
  await call('learn_grade', grade)
  await call('learn_grade', grade)
  assert.equal((await readLines(dir, 'practice.jsonl')).length, 1)
  assert.equal(JSON.parse((await tools.get('learn_graph').execute({}, exec))).text.includes('due'), true)
})

test('интервалы повторения растут и сбрасываются после подсказки', () => {
  const now = new Date('2026-01-01T00:00:00Z')
  const first = nextReview(null, { solved: true, hints: 0, confidence: 75 }, now)
  assert.equal(first.due, '2026-01-02T00:00:00.000Z')
  const second = nextReview(first, { solved: true, hints: 0, confidence: 75 }, now)
  assert.equal(second.due, '2026-01-04T00:00:00.000Z')
  assert.equal(nextReview(second, { solved: true, hints: 1, confidence: 75 }, now).streak, 0)
})

test('старые закрытые узлы требуют проверки цели после обновления', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-migration-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(cwd, 'lesson.json'), JSON.stringify({ approved: true, nodes: [{ id: 'n1', done: true }], recap: 'old' }))
  const lesson = await loadLesson(cwd)
  assert.equal(lesson.schemaVersion, 2)
  assert.equal(lesson.nodes[0].done, false)
  assert.equal(lesson.nodes[0].needGoal, true)
  assert.equal(lesson.recap, null)
})
