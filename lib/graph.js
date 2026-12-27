import { isAbsolute, join, resolve } from 'node:path'
import { readFile, stat } from 'node:fs/promises'

export const MAX_GRAPH_BYTES = 2 * 1024 * 1024
const INVALID = 'Файл графа повреждён или не является SVG'
const UNSAFE = 'Файл графа содержит небезопасное содержимое'
const SVG_NS = 'http://www.w3.org/2000/svg'

const DIMENSION = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:%|px|pt|em|rem|ex|pc|mm|cm|in)?$/i
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
const NUMBER_LIST = /^[0-9eE.,+\-\s]+$/
const PATH_DATA = /^[A-Za-z0-9eE.,+\-\s]*$/
const COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]+)$/i
const REFERENCE = /^(?:none|url\(#[A-Za-z_][A-Za-z0-9_.:-]*\))$/
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.:-]*$/
const FONT_FAMILY = /^[A-Za-z0-9\s,.-]+$/
const ORIENT = /^(?:auto|auto-start-reverse|[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)?)$/i
const TEXT_ANCHOR = /^(?:start|middle|end)$/
const FONT_WEIGHT = /^(?:normal|bold|bolder|lighter|[1-9]00)$/

const isDimension = value => DIMENSION.test(value)
const isNumber = value => NUMBER.test(value)
const ATTRIBUTE_VALIDATORS = {
  xmlns: value => value === SVG_NS,
  id: value => IDENTIFIER.test(value),
  width: isDimension, height: isDimension,
  x: isDimension, y: isDimension, x1: isDimension, y1: isDimension, x2: isDimension, y2: isDimension,
  cx: isDimension, cy: isDimension, r: isDimension, rx: isDimension, ry: isDimension,
  dx: isDimension, dy: isDimension, refX: isDimension, refY: isDimension,
  markerWidth: isDimension, markerHeight: isDimension, 'stroke-width': isDimension, 'font-size': isDimension,
  viewBox: value => NUMBER_LIST.test(value),
  points: value => NUMBER_LIST.test(value),
  d: value => PATH_DATA.test(value),
  fill: value => COLOR.test(value),
  stroke: value => COLOR.test(value),
  opacity: isNumber, 'fill-opacity': isNumber, 'stroke-opacity': isNumber,
  'font-family': value => FONT_FAMILY.test(value),
  'font-weight': value => FONT_WEIGHT.test(value),
  'text-anchor': value => TEXT_ANCHOR.test(value),
  'dominant-baseline': value => /^[a-z-]+$/i.test(value),
  'marker-end': value => REFERENCE.test(value),
  'marker-start': value => REFERENCE.test(value),
  'marker-mid': value => REFERENCE.test(value),
  orient: value => ORIENT.test(value),
  'fill-rule': value => /^(?:nonzero|evenodd)$/.test(value),
}

const ELEMENT_ATTRIBUTES = {
  svg: ['xmlns', 'width', 'height', 'viewBox', 'font-family', 'font-size', 'fill'],
  g: ['fill', 'stroke', 'stroke-width', 'font-family', 'font-size', 'font-weight', 'text-anchor', 'opacity'],
  defs: [],
  marker: ['id', 'viewBox', 'refX', 'refY', 'markerWidth', 'markerHeight', 'orient'],
  path: ['d', 'fill', 'stroke', 'stroke-width', 'fill-rule', 'fill-opacity', 'stroke-opacity', 'opacity'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry', 'fill', 'stroke', 'stroke-width',
    'fill-opacity', 'stroke-opacity', 'opacity'],
  line: ['x1', 'y1', 'x2', 'y2', 'stroke', 'stroke-width', 'marker-end', 'marker-start', 'marker-mid',
    'stroke-opacity', 'opacity'],
  circle: ['cx', 'cy', 'r', 'fill', 'stroke', 'stroke-width', 'fill-opacity', 'stroke-opacity', 'opacity'],
  ellipse: ['cx', 'cy', 'rx', 'ry', 'fill', 'stroke', 'stroke-width', 'fill-opacity', 'stroke-opacity', 'opacity'],
  polyline: ['points', 'fill', 'stroke', 'stroke-width', 'opacity'],
  polygon: ['points', 'fill', 'stroke', 'stroke-width', 'opacity'],
  text: ['x', 'y', 'dx', 'dy', 'fill', 'stroke', 'font-family', 'font-size', 'font-weight',
    'text-anchor', 'dominant-baseline', 'opacity'],
  tspan: ['x', 'y', 'dx', 'dy', 'fill', 'font-family', 'font-size', 'font-weight', 'text-anchor'],
  title: [],
  desc: [],
}

export function validateGraphSvg(input) {
  const invalid = { ok: false, code: 'invalid', message: INVALID }
  const unsafe = { ok: false, code: 'unsafe', message: UNSAFE }
  if (typeof input !== 'string') return invalid
  let text = input.replace(/^\uFEFF/, '')
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) return unsafe
  text = text.trim()
  if (!text) return invalid
  const declaration = /^<\?xml\s[\s\S]*?\?>\s*/i.exec(text)
  if (declaration) text = text.slice(declaration[0].length)
  if (text.includes('<?')) return unsafe

  const stack = []
  let sawRoot = false
  let i = 0
  while (i < text.length) {
    const lt = text.indexOf('<', i)
    if (lt === -1) {
      if (stack.length === 0 && text.slice(i).trim()) return invalid
      break
    }
    if (stack.length === 0 && text.slice(i, lt).trim()) return invalid
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4)
      if (end === -1) return invalid
      i = end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', lt)) {
      if (stack.length === 0) return invalid
      const end = text.indexOf(']]>', lt + 9)
      if (end === -1) return invalid
      i = end + 3
      continue
    }
    if (text.startsWith('<!', lt)) return unsafe

    let j = lt + 1
    let quote = null
    while (j < text.length) {
      const ch = text[j]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '>') break
      j++
    }
    if (j >= text.length) return invalid
    let raw = text.slice(lt + 1, j).trim()
    i = j + 1
    if (!raw) return invalid
    const closing = raw.startsWith('/')
    if (closing) raw = raw.slice(1).trim()
    let selfClosing = false
    if (!closing && raw.endsWith('/')) {
      selfClosing = true
      raw = raw.slice(0, -1).trimEnd()
    }
    const nameMatch = /^[A-Za-z_][A-Za-z0-9_.:-]*/.exec(raw)
    if (!nameMatch) return invalid
    const name = nameMatch[0]
    if (name.includes(':')) return unsafe
    let p = name.length
    if (closing) {
      if (raw.slice(p).trim() || selfClosing) return invalid
      if (stack.pop() !== name) return invalid
      if (stack.length === 0) sawRoot = true
      continue
    }
    if (stack.length === 0 && (name !== 'svg' || sawRoot)) return invalid
    const allowed = Object.hasOwn(ELEMENT_ATTRIBUTES, name) ? ELEMENT_ATTRIBUTES[name] : null
    if (!allowed) return unsafe

    const attrs = new Map()
    while (p < raw.length) {
      const space = /^\s+/.exec(raw.slice(p))
      if (!space) return invalid
      p += space[0].length
      if (p >= raw.length) break
      const attr = /^[A-Za-z_][A-Za-z0-9_.:-]*/.exec(raw.slice(p))
      if (!attr) return invalid
      const attrName = attr[0]
      p += attrName.length
      if (attrName.includes(':')) return unsafe
      const eq = /^\s*=\s*/.exec(raw.slice(p))
      if (!eq) return invalid
      p += eq[0].length
      const mark = raw[p]
      if (mark !== '"' && mark !== "'") return invalid
      p++
      const end = raw.indexOf(mark, p)
      if (end === -1) return invalid
      const value = raw.slice(p, end)
      p = end + 1
      if (attrs.has(attrName)) return invalid
      if (!allowed.includes(attrName)) return unsafe
      const check = ATTRIBUTE_VALIDATORS[attrName]
      if (!check || !check(value)) return unsafe
      attrs.set(attrName, value)
    }
    if (name === 'svg' && stack.length === 0 && attrs.get('xmlns') !== SVG_NS) return invalid
    if (selfClosing) {
      if (stack.length === 0) sawRoot = true
    } else {
      stack.push(name)
    }
  }
  if (stack.length !== 0 || !sawRoot) return invalid
  return { ok: true }
}

export function graphRoute(ctx, config) {
  return {
    kind: 'exact', path: '/plugins/dsh-learning/graph',
    async handler(req, res) {
      const send = (status, body) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(body))
      }
      if (req.method !== 'GET') return send(405, { error: 'Метод не поддерживается', code: 'method' })
      try {
        const id = new URL(req.url, 'http://localhost').searchParams.get('session')
        if (!id) return send(400, { error: 'Не указана сессия', code: 'session' })
        const sessions = ctx.sessions.list().filter(s => typeof s.header.cwd === 'string' && isAbsolute(s.header.cwd))
        const session = sessions.find(s => s.id === id)
        if (!session) return send(404, { error: 'Рабочая сессия не найдена', code: 'session' })
        const dataDir = config?.dataDir ?? 'learning'
        const dir = isAbsolute(dataDir) ? dataDir : resolve(session.header.cwd, dataDir)
        const file = join(dir, 'graph.svg')
        let info
        try {
          info = await stat(file)
        } catch (error) {
          if (error.code === 'ENOENT') return send(404, { error: 'Файл графа ещё не создан', code: 'missing' })
          throw error
        }
        if (!info.isFile()) return send(422, { error: INVALID, code: 'invalid' })
        if (info.size > MAX_GRAPH_BYTES) return send(413, { error: 'Файл графа слишком большой', code: 'too-large' })
        const svg = await readFile(file, 'utf8')
        const check = validateGraphSvg(svg)
        if (!check.ok) return send(422, { error: check.message, code: check.code })
        return send(200, { svg })
      } catch {
        return send(500, { error: 'Не удалось прочитать файл графа', code: 'read' })
      }
    },
  }
}
