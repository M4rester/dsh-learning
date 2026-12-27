import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { graphRoute, MAX_GRAPH_BYTES, validateGraphSvg } from '../lib/graph.js'
import { graphSvg } from '../lib/store.js'
import { removeTemp } from '../test-helpers/temp.js'

async function workspace(t, name = 'dsh-graph-') {
  const cwd = await mkdtemp(join(tmpdir(), name))
  t.after(() => removeTemp(cwd))
  await mkdir(join(cwd, 'learning'), { recursive: true })
  return cwd
}

function routeFor(cwd) {
  return graphRoute({ sessions: { list: () => [{ id: 'session-1', header: { cwd } }] } }, {})
}

async function request(route, method, url) {
  let status
  let text
  await route.handler({ method, url }, {
    writeHead(code) { status = code },
    end(body) { text = body },
  })
  return { status, body: JSON.parse(text) }
}

test('graph route serves the generated SVG of a listed session and restricts method/session', async t => {
  const cwd = await workspace(t)
  const svg = graphSvg([{ id: 'p1', text: 'Идея' }], [])
  await writeFile(join(cwd, 'learning', 'graph.svg'), svg)
  const route = routeFor(cwd)
  const ok = await request(route, 'GET', route.path + '?session=session-1')
  assert.equal(ok.status, 200)
  assert.equal(ok.body.svg, svg)
  assert.equal((await request(route, 'POST', route.path + '?session=session-1')).status, 405)
  assert.equal((await request(route, 'GET', route.path)).status, 400)
  assert.equal((await request(route, 'GET', route.path + '?session=unknown')).status, 404)
})

test('graph route distinguishes missing, corrupt, unsafe and oversized files', async t => {
  const missingCwd = await workspace(t)
  const missing = await request(routeFor(missingCwd), 'GET', '/plugins/dsh-learning/graph?session=session-1')
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'missing')

  const corruptCwd = await workspace(t)
  await writeFile(join(corruptCwd, 'learning', 'graph.svg'), 'это не svg')
  const corrupt = await request(routeFor(corruptCwd), 'GET', '/plugins/dsh-learning/graph?session=session-1')
  assert.equal(corrupt.status, 422)
  assert.equal(corrupt.body.code, 'invalid')

  const unsafeCwd = await workspace(t)
  await writeFile(join(unsafeCwd, 'learning', 'graph.svg'),
    graphSvg([{ id: 'p1', text: 'Идея' }], []).replace('</svg>', '<script>alert(1)</script></svg>'))
  const unsafe = await request(routeFor(unsafeCwd), 'GET', '/plugins/dsh-learning/graph?session=session-1')
  assert.equal(unsafe.status, 422)
  assert.equal(unsafe.body.code, 'unsafe')

  const largeCwd = await workspace(t)
  await writeFile(join(largeCwd, 'learning', 'graph.svg'),
    `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(MAX_GRAPH_BYTES)}</svg>`)
  const large = await request(routeFor(largeCwd), 'GET', '/plugins/dsh-learning/graph?session=session-1')
  assert.equal(large.status, 413)
  assert.equal(large.body.code, 'too-large')
})

test('validateGraphSvg accepts the generated graph and rejects active constructs or broken documents', () => {
  const svg = graphSvg(
    [{ id: 'p1', text: 'Первое' }, { id: 'p2', text: 'Второе' }],
    [{ premises: ['p1'], conclusion: 'p2' }],
  )
  assert.deepEqual(validateGraphSvg(svg), { ok: true })
  const unsafe = [
    svg.replace('</svg>', '<script>alert(1)</script></svg>'),
    svg.replace('</svg>', '<svg:script>alert(1)</svg:script></svg>'),
    svg.replace('</svg>', '<foreignObject><div>x</div></foreignObject></svg>'),
    svg.replace('<svg ', '<svg onload="alert(1)" '),
    svg.replace('</svg>', '<a href="javascript:alert(1)"><text>x</text></a></svg>'),
    svg.replace('</svg>', '<image href="https://example.com/x.png"/></svg>'),
    svg.replace('</svg>', '<rect style="fill:url(https://example.com/x)"/></svg>'),
    svg.replace('</svg>', '<style>@import "https://example.com/x.css";</style></svg>'),
    svg.replace('<svg ', '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x"><svg '),
    '<svg xmlns="http://www.w3.org/2000/svg" data-x=">" onload="alert(1)"></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="u\\72l(https://example.com/x)"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url&#40;https://example.com/x&#41;"/></svg>',
    '<?xml-stylesheet type="text/xsl" href="https://example.com/x.xsl"?><svg xmlns="http://www.w3.org/2000/svg"></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" xml:base="https://example.com/"><rect/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg"><use href="#x"/></svg>',
  ]
  for (const item of unsafe) assert.equal(validateGraphSvg(item).code, 'unsafe', item.slice(0, 80))
  for (const item of ['', 'не svg', '<div></div>', svg + ' лишнее']) {
    assert.equal(validateGraphSvg(item).code, 'invalid')
  }
})
