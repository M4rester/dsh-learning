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

async function renderGraph(dir, propositions, chains) {
  const label = (text) => text.replace(/["\[\]{}<>|`]/g, ' ').slice(0, 80)
  const lines = ['# Граф знаний', '', '```mermaid', 'flowchart TD']
  for (const row of propositions) lines.push(`  ${row.id}["${label(row.text)}"]`)
  for (const chain of chains) {
    for (const premise of chain.premises) lines.push(`  ${premise} --> ${chain.conclusion}`)
  }
  lines.push('```', '')
  await mkdir(dir, { recursive: true })
  await writeAtomic(join(dir, 'graph.md'), lines.join('\n'))
}

export function shuffle(list, random = Math.random) {
  const copy = [...list]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}
