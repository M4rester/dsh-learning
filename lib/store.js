/** Состояние урока и граф знаний: обычные файлы в папке `learning/` рабочего каталога. */
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { readText, writeAtomic } from './fsutil.js'
import {
  addLessonRecord, isLessonId, LEGACY_LESSON_ID, newLessonIndex, orphanedLessonIds, readIndex, readLessonFile,
  resolveLessonId, setSessionLesson, upsertLessonRecord, writeIndex, writeLessonFile,
} from './lessons.js'

export { isLessonId, LEGACY_LESSON_ID }

/** Машиночитаемые коды конфликтов раскладки, которые инструменты умеют лечить миграцией. */
export const LAYOUT_ERROR_CODES = Object.freeze({
  orphans: 'LEARNING_LAYOUT_ORPHANS',
  mixed: 'LEARNING_LAYOUT_MIXED',
  unindexed: 'LEARNING_LAYOUT_UNINDEXED',
})

const layoutError = (code, message) => Object.assign(new Error(message), { code })
const lessonIdOf = (lesson) => isLessonId(lesson?.id) ? lesson.id : LEGACY_LESSON_ID

/** Инструменты могут вызываться параллельно из разных сессий и процессов. */
export { locked } from './lock.js'

export function upgradeLesson(lesson) {
  if (!lesson || typeof lesson !== 'object' || Array.isArray(lesson)) {
    throw new Error('Файл урока повреждён: ожидается JSON-объект')
  }
  validateLessonShape(lesson)
  if (lesson.schemaVersion !== undefined && lesson.schemaVersion !== 2) {
    throw new Error(`Файл урока имеет неподдерживаемую schemaVersion: ${lesson.schemaVersion}`)
  }
  if (!lesson.schemaVersion) {
    lesson.schemaVersion = 2
    if (!lesson.saved) {
      for (const node of lesson.nodes ?? []) {
        if (node.done && !node.goalVerified) {
          Object.assign(node, { done: false, debt: Math.max(1, node.debt ?? 0), needGoal: true })
        }
      }
      lesson.recap = null
    }
  }
  return lesson
}

function validateLessonShape(lesson) {
  if (lesson.nodes !== undefined) {
    if (!Array.isArray(lesson.nodes)) throw new Error('Файл урока повреждён: nodes должен быть массивом')
    if (lesson.nodes.some(node => !node || typeof node !== 'object' || Array.isArray(node) || typeof node.id !== 'string')) {
      throw new Error('Файл урока повреждён: каждый узел nodes должен быть объектом с id')
    }
  }
  if (lesson.probes !== undefined && !Array.isArray(lesson.probes)) {
    throw new Error('Файл урока повреждён: probes должен быть массивом')
  }
}

function assertLessonObject(lesson) {
  if (!lesson || typeof lesson !== 'object' || Array.isArray(lesson)) throw new Error('Урок должен быть JSON-объектом')
}

function normalizeLessonForWrite(lesson, id) {
  assertLessonObject(lesson)
  validateLessonShape(lesson)
  if (lesson.schemaVersion !== undefined && lesson.schemaVersion !== 2) {
    throw new Error(`Неподдерживаемая schemaVersion урока: ${lesson.schemaVersion}`)
  }
  return { ...lesson, id, schemaVersion: 2 }
}

async function assertNoOrphans(dir) {
  const orphaned = await orphanedLessonIds(dir)
  if (orphaned.length > 0) {
    throw layoutError(
      LAYOUT_ERROR_CODES.orphans,
      `Индекс уроков отсутствует, но найдены файлы уроков: ${orphaned.join(', ')}. Восстановите индекс или выполните миграцию.`,
    )
  }
}

async function assertNoMixedLayout(dir, index) {
  if (!index) return
  if ((await readText(join(dir, 'lesson.json'))) !== '') {
    throw layoutError(
      LAYOUT_ERROR_CODES.mixed,
      'Обнаружены одновременно старый learning/lesson.json и lessons/index.json. Восстановите данные, не перезаписывая ни один из вариантов.',
    )
  }
}

async function assertIndexUsable(dir, index) {
  await assertNoMixedLayout(dir, index)
  const indexed = new Set(index.lessons.map(item => item.id))
  const unindexed = (await orphanedLessonIds(dir)).filter(id => !indexed.has(id))
  if (unindexed.length > 0) {
    throw layoutError(
      LAYOUT_ERROR_CODES.unindexed,
      `В папке lessons/ найдены файлы уроков, отсутствующие в индексе: ${unindexed.join(', ')}. Восстановите индекс, не перезаписывая файлы.`,
    )
  }
}

async function loadLessonById(dir, id) {
  const lesson = await readLessonFile(dir, id)
  if (lesson === null) throw new Error(`Файл урока ${id} не найден`)
  return upgradeLesson(lesson)
}

/**
 * Загрузить урок. Без id — урок по умолчанию из индекса или единственный legacy-урок.
 * В новом формате id можно указать явно.
 */
export async function loadLesson(dir, lessonId) {
  const index = await readIndex(dir)
  if (index) {
    await assertIndexUsable(dir, index)
    const id = resolveLessonId(index, { lessonId })
    return id ? loadLessonById(dir, id) : null
  }
  await assertNoOrphans(dir)
  const text = await readText(join(dir, 'lesson.json'))
  if (text === '') return null
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Файл learning/lesson.json повреждён: не удалось разобрать JSON')
    throw error
  }
  if (lessonId !== undefined && lessonId !== null) {
    if (!isLessonId(lessonId)) throw new Error(`Недопустимый id урока: ${lessonId}`)
    const actual = isLessonId(parsed?.id) ? parsed.id : LEGACY_LESSON_ID
    if (actual !== lessonId) throw new Error(`Урок ${lessonId} не найден`)
  }
  return upgradeLesson(parsed)
}

/** Загрузить урок текущей сессии (или явно указанный урок этой сессии). */
export async function loadLessonForSession(dir, sessionId, lessonId) {
  const index = await readIndex(dir)
  if (index) {
    await assertIndexUsable(dir, index)
    const id = resolveLessonId(index, { sessionId, lessonId })
    return id ? loadLessonById(dir, id) : null
  }
  return loadLesson(dir, lessonId)
}

/** Id текущего урока сессии без записи; для legacy — id урока или безопасный fallback. */
export async function currentLessonId(dir, sessionId) {
  const index = await readIndex(dir)
  if (index) {
    await assertIndexUsable(dir, index)
    return resolveLessonId(index, { sessionId })
  }
  const lesson = await loadLesson(dir)
  if (!lesson) return null
  return lessonIdOf(lesson)
}

function lessonSummary(lesson, { id, legacy, createdAt, updatedAt }) {
  return {
    id,
    topic: lesson.topic,
    goal: lesson.goal,
    saved: Boolean(lesson.saved),
    approved: Boolean(lesson.approved),
    nodesDone: (lesson.nodes ?? []).filter(node => node.done).length,
    nodesTotal: (lesson.nodes ?? []).length,
    legacy,
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  }
}

/** Список уроков без изменения файлов: метаданные для страницы и выбора урока. */
export async function listLessons(dir) {
  const index = await readIndex(dir)
  if (!index) {
    const lesson = await loadLesson(dir)
    if (!lesson) return []
    return [lessonSummary(lesson, { id: lessonIdOf(lesson), legacy: true })]
  }
  await assertIndexUsable(dir, index)
  const lessons = []
  for (const item of index.lessons) {
    const lesson = await loadLessonById(dir, item.id)
    lessons.push(lessonSummary(lesson, { id: item.id, legacy: false, createdAt: item.createdAt, updatedAt: item.updatedAt }))
  }
  return lessons
}

/**
 * Сохранить урок. Пока индекса нет, сохраняется legacy-файл `learning/lesson.json`;
 * после появления индекса запись идёт в `learning/lessons/<id>/lesson.json`.
 * Вызывающий держит locked(dir): без него два процесса могут перезаписать урок и индекс.
 */
export async function saveLesson(dir, lesson, lessonId) {
  assertLessonObject(lesson)
  const index = await readIndex(dir)
  if (!index) {
    await assertNoOrphans(dir)
    await mkdir(dir, { recursive: true })
    await writeAtomic(join(dir, 'lesson.json'), JSON.stringify(lesson, null, 2))
    return lesson
  }
  await assertIndexUsable(dir, index)
  const id = lessonId ?? lesson.id
  if (!isLessonId(id)) throw new Error('У урока нет допустимого id для сохранения в lessons/<id>/lesson.json')
  if (lessonId !== undefined && lesson.id !== undefined && lesson.id !== lessonId) {
    throw new Error(`id урока в данных (${lesson.id}) не совпадает с запрошенным (${lessonId})`)
  }
  const saved = normalizeLessonForWrite(lesson.id === id ? lesson : { ...lesson, id }, id)
  upsertLessonRecord(index, saved)
  await writeLessonFile(dir, id, saved)
  await writeIndex(dir, index)
  return saved
}

/** Создать урок в новом формате. Вызывающий держит locked(dir); legacy-данные сначала мигрируются. */
export async function createLesson(dir, lesson, options = {}) {
  assertLessonObject(lesson)
  let index = await readIndex(dir)
  if (!index) {
    if ((await readText(join(dir, 'lesson.json'))) !== '') {
      throw new Error('Данные 0.3.0 ещё не мигрированы: сначала выполните миграцию learning/')
    }
    await assertNoOrphans(dir)
    index = newLessonIndex()
  } else {
    await assertIndexUsable(dir, index)
  }
  const id = addLessonRecord(index, lesson, {
    makeDefault: options.makeDefault !== false,
    sessionId: options.sessionId,
    now: options.now,
  })
  const saved = normalizeLessonForWrite({ ...lesson, id }, id)
  await writeLessonFile(dir, id, saved)
  await writeIndex(dir, index)
  return saved
}

/** Выбрать текущий урок для сессии. Вызывающий держит locked(dir). */
export async function selectLessonForSession(dir, sessionId, lessonId, now) {
  const index = await readIndex(dir)
  if (!index) throw new Error('Уроки ещё не мигрированы: выбора урока в старом формате нет')
  await assertIndexUsable(dir, index)
  setSessionLesson(index, sessionId, lessonId, now)
  await writeIndex(dir, index)
  return index
}

export async function appendLine(dir, file, value) {
  await mkdir(dir, { recursive: true })
  const path = join(dir, file)
  const existing = await readText(path)
  // Оборванная последняя строка не должна склеиваться с новой записью: иначе обе станут нечитаемыми.
  const separator = existing !== '' && !existing.endsWith('\n') ? '\n' : ''
  await appendFile(path, `${separator}${JSON.stringify(value)}\n`, 'utf8')
}

/** Строки, испорченные ручной правкой, пропускаются, а не ломают весь граф. */
export async function readLines(dir, file) {
  const rows = []
  for (const line of (await readText(join(dir, file))).split('\n')) {
    if (line.trim() === '') continue
    try { rows.push(JSON.parse(line)) } catch { /* пропуск */ }
  }
  return rows
}

/** Возвращает порядок прохождения узлов или бросает ошибку с понятным для модели текстом. */
export function planOrder(nodes) {
  const byId = new Map()
  for (const node of nodes) {
    if (byId.has(node.id)) throw new Error(`Повторяющийся id узла: ${node.id}`)
    byId.set(node.id, node)
  }
  const order = []
  const state = new Map()
  const visit = (id) => {
    if (state.get(id) === 'done') return
    if (state.get(id) === 'open') throw new Error(`Цикл в зависимостях около узла ${id}`)
    state.set(id, 'open')
    for (const need of byId.get(id).needs ?? []) {
      if (!byId.has(need)) throw new Error(`Узел ${id} ссылается на несуществующий узел ${need}`)
      visit(need)
    }
    state.set(id, 'done')
    order.push(id)
  }
  for (const node of nodes) visit(node.id)
  return order
}

export const normalize = (text) => text.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Доля общих слов (Жаккар): грубый, но предсказуемый поиск похожих утверждений. */
export function similarity(a, b) {
  const x = new Set(normalize(a).split(' '))
  const y = new Set(normalize(b).split(' '))
  const common = [...x].filter(word => y.has(word)).length
  return common / (x.size + y.size - common)
}

export async function addToGraph(dir, propositions, chains) {
  if (new Set(propositions.map(p => p.id)).size !== propositions.length ||
    propositions.some(p => !p.id.trim() || !p.text.trim())) throw new Error('Пустые или повторяющиеся id утверждений')
  const known = await readLines(dir, 'propositions.jsonl')
  const ids = new Map()
  const added = []
  const similar = []
  let next = Math.max(0, ...known.map(row => Number(/^p(\d+)$/.exec(row.id)?.[1]) || 0)) + 1
  for (const item of propositions) {
    const same = known.find(row => normalize(row.text) === normalize(item.text))
    if (same) { ids.set(item.id, same.id); continue }
    const near = known.find(row => similarity(row.text, item.text) >= 0.7)
    if (near) similar.push({ new_text: item.text, existing_id: near.id, existing_text: near.text })
    const row = { id: `p${next++}`, text: item.text, ...(item.source && { source: item.source }) }
    known.push(row)
    added.push(row)
    ids.set(item.id, row.id)
  }
  const exists = new Set(known.map(row => row.id))
  const resolve = (ref) => {
    const id = ids.get(ref) ?? ref
    if (!exists.has(id)) throw new Error(`Цепочка ссылается на неизвестное утверждение ${ref}`)
    return id
  }
  // Сначала проверяются все ссылки, чтобы неверный вызов ничего не записал наполовину.
  const resolved = chains.map(chain => ({
    premises: chain.premises.map(resolve), conclusion: resolve(chain.conclusion),
  }))
  if (resolved.some(c => !c.premises.length || new Set(c.premises).size !== c.premises.length || c.premises.includes(c.conclusion))) {
    throw new Error('Цепочка должна содержать разные посылки и отдельный вывод')
  }
  const old = await readLines(dir, 'chains.jsonl')
  const key = (chain) => `${[...chain.premises].sort().join('+')}>${chain.conclusion}`
  const seen = new Set(old.map(key))
  const fresh = resolved.filter(chain => !seen.has(key(chain)) && seen.add(key(chain)))
  for (const row of added) await appendLine(dir, 'propositions.jsonl', row)
  for (const row of fresh) await appendLine(dir, 'chains.jsonl', row)
  await renderGraph(dir, known, [...old, ...fresh])
  return { saved: Object.fromEntries(ids), new_propositions: added.length, new_chains: fresh.length, similar }
}

export async function recordSources(dir, lessonId, propositions, saved) {
  const rows = await readLines(dir, 'sources.jsonl')
  for (const p of propositions) {
    const source = { lesson: lessonId, node: p.node, proposition: saved[p.id] }
    if (!rows.some(r => r.lesson === source.lesson && r.node === source.node && r.proposition === source.proposition)) {
      await appendLine(dir, 'sources.jsonl', source)
      rows.push(source)
    }
  }
}

/** Перенос прогресса при перестройке плана. Долг после ошибки нельзя снять ни known, ни удалением узла. */
export function mergeProgress(oldNodes, newNodes, probes = []) {
  const used = new Set()
  const merged = newNodes.map(node => {
    const old = oldNodes.find(o => !used.has(o) && normalize(o.title) === normalize(node.title))
    if (old) used.add(old)
    const { done, predicted = false, debt = 0, needGoal = false, needsReexplain = false, asked = [], reexplained = [], goalVerified = false, pending = null } = old ?? {}
    const evidence = probes.filter(p => normalize(p.skill) === normalize(node.title))
    const last = evidence.at(-1)
    const verified = node.known && last?.result === 'верно' &&
      (last.confidence >= 75 || evidence.slice(-2).every(p => p.result === 'верно') && evidence.length >= 2)
    return {
      id: node.id, title: node.title, needs: node.needs,
      done: debt > 0 ? false : Boolean(done || verified),
      predicted, debt, needGoal, needsReexplain, asked, reexplained, goalVerified, pending,
    }
  })
  const lost = oldNodes.find(o => o.debt > 0 && !used.has(o))
  if (lost) throw new Error(`Нельзя убрать или переименовать узел с непроработанной ошибкой: ${lost.title}`)
  for (const id of planOrder(merged)) {
    const node = merged.find(n => n.id === id)
    if (node.needs.some(need => !merged.find(n => n.id === need).done)) node.done = false
  }
  return merged
}

export function assertCanCheck(node, args) {
  if ((node.asked ?? []).includes(normalize(args.question))) throw new Error('Этот вопрос уже был. Задай новый.')
  if (!node.needsReexplain) return
  const again = args.reexplanation?.trim() ?? ''
  if (again.length < 80) throw new Error('После ошибки нужно reexplanation: новое объяснение не короче 80 символов')
  if ((node.reexplained ?? []).some(old => similarity(old, again) >= 0.8)) {
    throw new Error('Это объяснение уже было. Объясни другим способом.')
  }
}

export function applyCheck(node, args, passed) {
  node.asked = [...node.asked ?? [], normalize(args.question)]
  if (args.reexplanation) node.reexplained = [...node.reexplained ?? [], args.reexplanation]
  if (!passed) {
    Object.assign(node, { done: false, debt: 2, needGoal: true, goalVerified: false, needsReexplain: true })
    return
  }
  node.needsReexplain = false
  if (args.goal_check) node.needGoal = false
  else if (!node.goalVerified) node.needGoal = true
  if (args.goal_check) node.goalVerified = true
  if (node.debt > 0) {
    node.debt -= 1
    if (node.debt === 0 && node.needGoal) node.debt = 1
  }
  node.done = !node.debt && !node.needGoal
}

/** Интервалы в днях отсчитываются от последней попытки. */
export function nextReview(previous, { solved, hints, confidence }, now = new Date()) {
  const streak = solved && hints === 0 && (confidence == null || confidence >= 50)
    ? (previous?.streak ?? 0) + 1 : 0
  const days = [0, 1, 3, 7, 14, 30][Math.min(streak, 5)]
  return { streak, due: new Date(now.getTime() + days * 86400000).toISOString() }
}

export function reviewSchedule(practice) {
  const schedule = {}
  for (const entry of Array.isArray(practice) ? practice : []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const at = typeof entry.at === 'number' ? entry.at : Date.parse(entry.at)
    if (!Number.isFinite(at)) continue
    for (const id of Array.isArray(entry.targets) ? entry.targets : []) {
      if (typeof id !== 'string' || id === '') continue
      schedule[id] = { ...nextReview(schedule[id], entry, new Date(at)), last: entry.at }
    }
  }
  return schedule
}

export function assertAllDone(lesson) {
  if (!lesson.approved) throw new Error('План ещё не одобрен')
  const left = lesson.nodes.filter(node => !node.done).map(node => node.id)
  if (left.length > 0) throw new Error(`Не пройдены узлы: ${left.join(', ')}`)
}

/**
 * Каждый разобранный на уроке узел должен быть раскрыт в самом объяснении ученика: модель приводит
 * дословные цитаты, а код проверяет, что они там есть и не повторяют друг друга.
 */
export function assertCovered(lesson, coverage = []) {
  const recap = normalize(lesson.recap ?? '')
  const used = []
  for (const node of lesson.nodes.filter(n => n.goalVerified)) {
    const quote = normalize(coverage.find(item => item.node === node.id)?.quote ?? '')
    if (quote.length < 12 || !recap.includes(quote) || used.some(q => q.includes(quote) || quote.includes(q))) {
      throw new Error(`В объяснении ученика не раскрыт узел ${node.id} «${node.title}». Нужна своя дословная цитата из learn_recap. `
        + 'Если её нет, вызови learn_recap снова и попроси раскрыть эту идею, либо learn_save с recap_correct=false.')
    }
    used.push(quote)
  }
}

/** Объяснение своими словами не принято: цель урока открывается заново. */
export function reopenGoal(lesson) {
  const goal = lesson.nodes.findLast(node => !lesson.nodes.some(other => other.needs.includes(node.id)))
  Object.assign(goal, { done: false, predicted: true, debt: 2, needGoal: true, goalVerified: false, needsReexplain: true })
  lesson.recap = null
  return goal
}

const escapeXml = (value) => value.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

/** Перенос по словам: подписи не обрезаются. */
export function wrap(value, width = 34) {
  const lines = ['']
  for (const word of value.split(/\s+/).flatMap(w => w.match(new RegExp(`.{1,${width}}`, 'gu')) ?? [])) {
    const line = lines[lines.length - 1]
    if (line === '') lines[lines.length - 1] = word
    else if (line.length + word.length < width) lines[lines.length - 1] = `${line} ${word}`
    else lines.push(word)
  }
  return lines
}

/** Простая послойная схема: посылки сверху, выводы ниже. */
export function graphSvg(propositions, chains) {
  const level = new Map(propositions.map(row => [row.id, 0]))
  for (let pass = 0; pass < propositions.length; pass++) {
    for (const chain of chains) {
      for (const premise of chain.premises) {
        const next = (level.get(premise) ?? 0) + 1
        if (next > level.get(chain.conclusion) && next < propositions.length) level.set(chain.conclusion, next)
      }
    }
  }
  const W = 280, GAP = 30, LINE = 17
  const rows = []
  for (const row of propositions) (rows[level.get(row.id)] ??= []).push({ ...row, lines: wrap(`${row.id}. ${row.text}`) })
  const layers = rows.filter(Boolean)
  const width = Math.max(1, ...layers.map(l => l.length)) * (W + GAP) + GAP
  const box = new Map()
  let y = GAP
  for (const layer of layers) {
    const height = Math.max(...layer.map(n => n.lines.length)) * LINE + 18
    let x = (width - layer.length * (W + GAP) + GAP) / 2
    for (const node of layer) {
      box.set(node.id, { x, y, height: node.lines.length * LINE + 18, lines: node.lines })
      x += W + GAP
    }
    y += height + 60
  }
  const edges = chains.flatMap(chain => chain.premises.map(premise => [box.get(premise), box.get(chain.conclusion)]))
    .filter(([a, b]) => a && b)
    .map(([a, b]) => `<line x1="${a.x + W / 2}" y1="${a.y + a.height}" x2="${b.x + W / 2}" y2="${b.y}" stroke="#64748b" stroke-width="1.5" marker-end="url(#arrow)"/>`)
  const nodes = [...box.values()].map(n =>
    `<rect x="${n.x}" y="${n.y}" width="${W}" height="${n.height}" rx="8" fill="#eef4ff" stroke="#4f7bd9"/>`
    + n.lines.map((line, i) => `<text x="${n.x + 12}" y="${n.y + 22 + i * LINE}">${escapeXml(line)}</text>`).join(''))
  const total = y - 60 + GAP
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${total}" viewBox="0 0 ${width} ${total}" font-family="Segoe UI, sans-serif" font-size="13" fill="#111">`
    + '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#64748b"/></marker></defs>'
    + `<rect width="100%" height="100%" fill="#fff"/>${edges.join('')}${nodes.join('')}</svg>\n`
}

export async function renderGraph(dir, propositions, chains) {
  await mkdir(dir, { recursive: true })
  await writeAtomic(join(dir, 'graph.svg'), graphSvg(propositions, chains))
  const lines = ['# Граф знаний', '', '![Граф знаний](graph.svg)', '', '## Утверждения', '']
  for (const row of propositions) {
    const from = chains.filter(chain => chain.conclusion === row.id).map(chain => chain.premises.join(' + '))
    lines.push(`- **${row.id}**. ${row.text}${from.length > 0 ? ` _(следует из ${from.join('; ')})_` : ''}`)
  }
  await writeAtomic(join(dir, 'graph.md'), `${lines.join('\n')}\n`)
}

export function shuffle(list, random = Math.random) {
  const copy = [...list]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}
