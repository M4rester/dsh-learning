import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, stat, symlink } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { loadLesson } from '../lib/store.js'
import { loadTools } from '../test-helpers/tools.js'
import { removeTemp } from '../test-helpers/temp.js'

const { apply: applyTools } = await loadTools()

function host(config = {}) {
  let workingDirectory
  const guards = []
  const disposers = []
  const effect = fn => {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
    return dispose
  }
  apply({
    inject(deps, callback) {
      if (deps[0] === 'webServer') {
        callback({
          effect,
          sessions: { list: () => [] },
          webServer: { register: () => () => {} },
          on: () => () => {},
        })
      } else if (deps[0] === 'tools') {
        callback({
          effect,
          tools: {
            guard(guard) {
              guards.push(guard)
              return () => {
                const index = guards.indexOf(guard)
                if (index >= 0) guards.splice(index, 1)
              }
            },
          },
          get(name) { return name === 'workingDirectory' ? workingDirectory : undefined },
        })
      }
    },
  }, config)
  return {
    guards,
    setWorkingDirectory(service) { workingDirectory = service },
    dispose() { for (const dispose of [...disposers].reverse()) dispose?.() },
  }
}

function execution(name, args, session) {
  return { name, arguments: args, agent: { id: 'session-1', session } }
}

test('registered guard blocks writes and edits inside learning, including .., case and symlinks', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-guard-'))
  t.after(() => removeTemp(root))
  const cwd = join(root, 'current')
  const original = join(root, 'original')
  await mkdir(join(cwd, 'learning'), { recursive: true })
  await mkdir(join(original, 'learning'), { recursive: true })
  await mkdir(original, { recursive: true })
  const h = host()
  h.setWorkingDirectory({ get: () => cwd })
  assert.equal(h.guards.length, 1, 'the root host registers one global guard')
  const guard = h.guards[0]
  const session = { id: 'session-1', header: { cwd: original } }
  const call = (name, args) => guard(execution(name, args, session))
  const denied = result => {
    assert.equal(typeof result, 'string')
    assert.match(result, /learning/)
    assert.match(result, /learn_\*/)
    assert.match(result, /Чтение разрешено/)
  }
  const allowed = result => assert.equal(result, undefined)

  denied(call('write', { file_path: join(cwd, 'learning', 'lesson.json'), content: 'x' }))
  denied(call('write', { file_path: join(original, 'learning', 'lesson.json'), content: 'x' }))
  denied(call('write', { file_path: 'learning/new.txt', content: 'x' }))
  denied(call('write', { file_path: 'other/../learning/new.txt', content: 'x' }))
  denied(call('edit', { file_path: join(cwd, 'learning', 'lesson.json'), old_string: 'a', new_string: 'b' }))
  allowed(call('write', { file_path: join(root, 'outside.txt'), content: 'x' }))
  allowed(call('write', { file_path: 'learning2/file.txt', content: 'x' }))
  allowed(call('write', { file_path: 'learning2/../outside2.txt', content: 'x' }))
  allowed(call('read', { file_path: join(cwd, 'learning', 'lesson.json') }))
  allowed(call('glob', { pattern: '**', path: 'learning' }))
  allowed(call('learn_save', {}))
  if (process.platform === 'win32') {
    denied(call('write', { file_path: join(cwd, 'LEARNING', 'lesson.json'), content: 'x' }))
  }

  const alias = join(cwd, 'alias')
  let linked = false
  try {
    await symlink(join(cwd, 'learning'), alias, process.platform === 'win32' ? 'junction' : 'dir')
    linked = true
  } catch { /* платформа не разрешает ссылки — отдельная ветка не выполняется */ }
  if (linked) denied(call('write', { file_path: join(alias, 'through-link.txt'), content: 'x' }))
  h.dispose()
})

const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')

test('guard checks every apply_patch target and only mutating str_replace_editor commands', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-patch-guard-'))
  t.after(() => removeTemp(root))
  const cwd = join(root, 'project')
  await mkdir(join(cwd, 'learning'), { recursive: true })
  const h = host()
  h.setWorkingDirectory({ get: () => cwd })
  const guard = h.guards[0]
  const session = { id: 'session-1', header: { cwd } }
  const call = (name, args) => guard(execution(name, args, session))
  const denied = result => assert.equal(typeof result, 'string')
  const allowed = result => assert.equal(result, undefined)

  denied(call('apply_patch', { input: patch('*** Add File: learning/a.txt', '+x') }))
  denied(call('apply_patch', { input: patch('*** Update File: learning/a.txt', '@@', ' a', '+b') }))
  denied(call('apply_patch', { input: patch('*** Delete File: learning/a.txt') }))
  denied(call('apply_patch', { input: patch('*** Update File: outside.txt', '*** Move to: learning/moved.txt', '@@', ' a', '+b') }))
  denied(call('apply_patch', { input: patch('*** Update File: learning/a.txt', '*** Move to: outside.txt', '@@', ' a', '+b') }))
  denied(call('apply_patch', { input: patch('*** Add File: outside.txt', '+x', '*** Add File: learning/b.txt', '+y') }))
  allowed(call('apply_patch', { input: patch('*** Add File: outside.txt', '+x', '*** Update File: other.txt', '*** Move to: moved.txt', '@@', ' a', '+b') }))
  allowed(call('apply_patch', {
    input: patch('*** Update File: notes.txt', '@@', ' *** Add File: learning/example.txt'),
  }))
  denied(call('apply_patch', {
    input: patch('*** Add File: outside.txt', '+x', '\u0085*** Add File: learning/evil.txt', '+y'),
  }))
  denied(call('apply_patch', { input: patch() }))
  denied(call('apply_patch', { input: patch('*** Update File: learning/a.txt', '*** Move to:', '@@') }))

  const inside = join(cwd, 'learning', 'a.txt')
  denied(call('str_replace_editor', { command: 'create', path: inside, file_text: 'x' }))
  denied(call('str_replace_editor', { command: 'str_replace', path: inside, old_str: 'a', new_str: 'b' }))
  denied(call('str_replace_editor', { command: 'insert', path: inside, insert_line: 0, new_str: 'x' }))
  allowed(call('str_replace_editor', { command: 'view', path: inside }))
  allowed(call('str_replace_editor', { command: 'create', path: join(root, 'safe.txt'), file_text: 'x' }))
  h.dispose()
})

test('guard fails closed without a working directory and protects an absolute dataDir', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-guard-cwd-'))
  t.after(() => removeTemp(root))
  const cwd = join(root, 'project')
  await mkdir(join(cwd, 'learning'), { recursive: true })
  const noCwd = { id: 'session-1', header: {} }
  const call = (guard, name, args, session = noCwd) => guard(execution(name, args, session))

  const h1 = host()
  assert.equal(h1.guards.length, 1)
  assert.equal(typeof call(h1.guards[0], 'write', { file_path: 'learning/x.txt', content: 'x' }), 'string')
  assert.equal(typeof call(h1.guards[0], 'write', { file_path: join(cwd, 'learning', 'x.txt'), content: 'x' }), 'string')

  const dataDir = join(root, 'data')
  await mkdir(dataDir)
  const h2 = host({ dataDir })
  assert.equal(typeof call(h2.guards[0], 'write', { file_path: join(dataDir, 'x.txt'), content: 'x' }), 'string')
  assert.equal(call(h2.guards[0], 'write', { file_path: join(root, 'outside.txt'), content: 'x' }), undefined)
  assert.equal(typeof call(h2.guards[0], 'write', { file_path: 'relative.txt', content: 'x' }), 'string')

  const h3 = host()
  assert.equal(typeof call(h3.guards[0], 'write', { file_path: 'learning/x.txt', content: 'x' },
    { id: 'session-1', header: { cwd } }), 'string')
  h1.dispose(); h2.dispose(); h3.dispose()
})

test('guard expands home prefixes and local admin-share UNC aliases', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-guard-alias-'))
  t.after(() => removeTemp(root))
  const home = await mkdtemp(join(homedir(), 'dsh-guard-home-'))
  t.after(() => removeTemp(home))
  const cwd = join(root, 'project')
  await mkdir(join(cwd, 'learning'), { recursive: true })
  const h = host({ dataDir: home })
  h.setWorkingDirectory({ get: () => cwd })
  const guard = h.guards[0]
  const session = { id: 'session-1', header: { cwd } }
  const call = (name, args) => guard(execution(name, args, session))
  assert.equal(typeof call('write', { file_path: '~/' + home.split(/[\\/]/).at(-1) + '/x.txt', content: 'x' }), 'string')
  if (process.platform === 'win32') {
    assert.equal(typeof call('write', { file_path: '~\\' + home.split(/[\\/]/).at(-1) + '\\x.txt', content: 'x' }), 'string')
    const local = join(home, 'x.txt')
    const drive = /^([A-Za-z]):\\(.*)$/.exec(local)
    if (drive) {
      const unc = `\\\\localhost\\${drive[1]}$\\${drive[2]}`
      let reachable = true
      try { await stat(unc) } catch (error) {
        if (error.code !== 'ENOENT') reachable = false
      }
      if (reachable) assert.equal(typeof call('write', { file_path: unc, content: 'x' }), 'string')
    }
  }
  h.dispose()
})

test('guard falls back to header.cwd when the recorded working directory disappeared', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-guard-missing-'))
  t.after(() => removeTemp(root))
  const project = join(root, 'project')
  await mkdir(join(project, 'learning'), { recursive: true })
  const alias = join(project, 'workspace')
  let linked = false
  try {
    await symlink(join(project, 'learning'), alias, process.platform === 'win32' ? 'junction' : 'dir')
    linked = true
  } catch { /* платформа не разрешает ссылки */ }
  if (!linked) return
  const h = host()
  h.setWorkingDirectory({ get: () => join(project, 'deleted') })
  const guard = h.guards[0]
  const session = { id: 'session-1', header: { cwd: project } }
  assert.equal(typeof guard(execution('write', { file_path: 'workspace/x.txt', content: 'x' }, session)), 'string')
  h.dispose()
})

test('learning tools still write learning/ while the registered guard is active', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-guard-learn-'))
  t.after(() => removeTemp(cwd))
  const h = host()
  const guard = h.guards[0]
  const tools = new Map()
  applyTools({
    tools: {
      register(tool) {
        tools.set(tool.name, {
          ...tool,
          async execute(args, exec) {
            const denied = guard({ name: tool.name, arguments: args, agent: exec.agent })
            if (denied) throw new Error(denied)
            return tool.execute(args, exec)
          },
        })
      },
    },
    userQuestions: { ask: async () => ({ answers: [] }) },
  })
  const exec = { agent: { session: { header: { cwd } } } }
  await tools.get('learn_start').execute({ topic: 'Тема', goal: 'Цель' }, exec)
  const dir = join(cwd, 'learning')
  const index = JSON.parse(await readFile(join(dir, 'lessons', 'index.json'), 'utf8'))
  assert.equal(index.schemaVersion, 1)
  assert.equal(index.lessons.length, 1)
  const lesson = await loadLesson(dir)
  assert.equal(lesson.topic, 'Тема')
  assert.equal(lesson.goal, 'Цель')
  h.dispose()
})

test('Learning preset explicitly forbids changing learning files and bypassing through shell', async () => {
  const preset = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(preset, /learning\//)
  assert.match(preset, /не изменяй/i)
  assert.match(preset, /shell|терминал/i)
  assert.match(preset, /читать.*можно|чтение разрешено/i)
})
