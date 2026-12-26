/** Состояние урока и граф знаний: обычные файлы в папке `learning/` рабочего каталога. */
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const queues = new Map()

/** Инструменты могут вызываться параллельно, поэтому изменения одной папки идут по очереди. */
export function locked(dir, fn) {
  const run = (queues.get(dir) ?? Promise.resolve()).then(fn)
  queues.set(dir, run.catch(() => {}))
  return run
}

async function readText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
}

async function writeAtomic(path, text) {
  await writeFile(`${path}.tmp`, text, 'utf8')
  await rename(`${path}.tmp`, path)
}

export async function loadLesson(dir) {
  const text = await readText(join(dir, 'lesson.json'))
  return text === '' ? null : JSON.parse(text)
}

export async function saveLesson(dir, lesson) {
  await mkdir(dir, { recursive: true })
  await writeAtomic(join(dir, 'lesson.json'), JSON.stringify(lesson, null, 2))
}

export async function archiveLesson(dir) {
  await mkdir(join(dir, 'archive'), { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  await rename(join(dir, 'lesson.json'), join(dir, 'archive', `${stamp}.json`))
}

export async function appendLine(dir, file, value) {
  await mkdir(dir, { recursive: true })
  await appendFile(join(dir, file), `${JSON.stringify(value)}\n`, 'utf8')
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
  const known = await readLines(dir, 'propositions.jsonl')
  const ids = new Map()
  const added = []
  const similar = []
  let next = known.length + 1
  for (const item of propositions) {
    const same = known.find(row => normalize(row.text) === normalize(item.text))
    if (same) { ids.set(item.id, same.id); continue }
    const near = known.find(row => similarity(row.text, item.text) >= 0.7)
    if (near) similar.push({ new_text: item.text, existing_id: near.id, existing_text: near.text })
    const row = { id: `p${next++}`, text: item.text }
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
  const old = await readLines(dir, 'chains.jsonl')
  const key = (chain) => `${[...chain.premises].sort().join('+')}>${chain.conclusion}`
  const seen = new Set(old.map(key))
  const fresh = resolved.filter(chain => !seen.has(key(chain)) && seen.add(key(chain)))
  for (const row of added) await appendLine(dir, 'propositions.jsonl', row)
  for (const row of fresh) await appendLine(dir, 'chains.jsonl', row)
  await renderGraph(dir, known, [...old, ...fresh])
  return { saved: Object.fromEntries(ids), new_propositions: added.length, new_chains: fresh.length, similar }
}

/** Перенос прогресса при перестройке плана. Долг после ошибки нельзя снять ни known, ни удалением узла. */
export function mergeProgress(oldNodes, newNodes) {
  const used = new Set()
  const merged = newNodes.map(node => {
    const old = oldNodes.find(o => !used.has(o) && (
      normalize(o.title) === normalize(node.title) || (o.id === node.id && similarity(o.title, node.title) >= 0.5)))
    if (old) used.add(old)
    const { done, predicted = false, debt = 0, needGoal = false, needsReexplain = false, asked = [], reexplained = [] } = old ?? {}
    return {
      id: node.id, title: node.title, needs: node.needs,
      done: debt > 0 ? false : Boolean(node.known || done),
      predicted, debt, needGoal, needsReexplain, asked, reexplained,
    }
  })
  const lost = oldNodes.find(o => o.debt > 0 && !used.has(o))
  if (lost) throw new Error(`Нельзя убрать или переименовать узел с непроработанной ошибкой: ${lost.title}`)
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
    Object.assign(node, { debt: 2, needGoal: true, needsReexplain: true })
    return
  }
  node.needsReexplain = false
  if (node.debt > 0) {
    node.debt -= 1
    if (args.goal_check) node.needGoal = false
    if (node.debt === 0 && node.needGoal) node.debt = 1
  }
  node.done = !node.debt
}

export function assertAllDone(lesson) {
  if (!lesson.approved) throw new Error('План ещё не одобрен')
  const left = lesson.nodes.filter(node => !node.done).map(node => node.id)
  if (left.length > 0) throw new Error(`Не пройдены узлы: ${left.join(', ')}`)
}

/** Объяснение своими словами не принято: цель урока открывается заново. */
export function reopenGoal(lesson) {
  const goal = lesson.nodes.findLast(node => !lesson.nodes.some(other => other.needs.includes(node.id)))
  Object.assign(goal, { done: false, predicted: true, debt: 2, needGoal: true, needsReexplain: true })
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
