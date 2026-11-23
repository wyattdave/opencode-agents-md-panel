import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ts from 'typescript'

const here = dirname(fileURLToPath(import.meta.url))

/** Compile src/gui.tsx the way the bundle does, then run it against the app's registry. */
async function loadDefinition() {
  const source = await readFile(join(here, '..', 'src', 'gui.tsx'), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      jsxFactory: 'jsx',
      jsxFragmentFactory: 'Fragment',
    },
  })

  const solid = {
    createSignal: (initial) => {
      let value = initial
      return [
        () => value,
        (next) => {
          value = typeof next === 'function' ? next(value) : next
        },
      ]
    },
    createMemo: (fn) => () => fn(),
    createEffect: (fn) => fn(),
    untrack: (fn) => fn(),
    Show: 'Show',
    For: 'For',
  }

  const context = {
    exports: {},
    Fragment: 'Fragment',
    jsx: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    require: (name) => {
      if (name === 'solid-js') return solid
      if (name === '@opencode/plugin/gui') {
        return {
          Plugin: { define: (definition) => definition },
          SettingsPage: 'SettingsPage',
          Style: 'Style',
        }
      }
      if (name === '../rpc.mjs') return { Agents: 'Agents' }
      if (name === './panel.css?inline') return { default: '.oc-agents {}' }
      throw new Error(`Unexpected module: ${name}`)
    },
  }

  vm.runInNewContext(compiled.outputText, context)
  return context.exports.default
}

function fakeContext(overrides = {}) {
  const entries = new Map()
  const calls = []
  const files = overrides.files ?? [
    {
      path: 'C:\\Users\\me\\.config\\opencode\\AGENTS.md',
      display: '~\\.config\\opencode\\AGENTS.md',
      scope: 'global',
      kind: 'agents',
      exists: true,
      size: 24,
    },
    {
      path: 'C:\\work\\app\\AGENTS.md',
      display: 'C:\\work\\app\\AGENTS.md',
      scope: 'project',
      kind: 'agents',
      exists: false,
      size: 0,
    },
  ]

  const ctx = {
    id: 'opencode-agents-md',
    t: (key) => ({ title: 'AGENTS.md', description: 'View and edit the instruction files OpenCode loads.' })[key] ?? key,
    add: (registry, value) => {
      entries.set(registry, value)
    },
    sessions: { current: overrides.session ?? (() => undefined) },
    servers: overrides.servers ?? { list: () => [], get: () => undefined },
    client: {
      agent: {
        list: async (input) => {
          calls.push({ method: 'agent.list', input })
          return { data: [
            { id: 'frontend-designer', mode: 'subagent', hidden: false },
            { id: 'general', mode: 'subagent', hidden: false },
            { id: 'build', mode: 'primary', hidden: false },
          ] }
        },
      },
      rpc: () => ({
        list: async (input, options) => {
          calls.push({ method: 'list', input, options })
          return { workspace: input.directory, files }
        },
        read: async (input, options) => {
          calls.push({ method: 'read', input, options })
          const file = files.find((candidate) => candidate.path === input.path)
          return { ...file, content: '' }
        },
        write: async (input, options) => {
          calls.push({ method: 'write', input, options })
          return { ...files[0], exists: true }
        },
      }),
    },
    dialogs: { confirm: async () => true },
    toast: { show: () => ({ dismiss() {} }) },
    system: { copy: async () => {} },
    ui: { Loader: 'Loader', Button: 'Button', IconButton: 'IconButton' },
    desktop: undefined,
  }

  return { ctx, entries, calls, files }
}

function descendants(node, found = []) {
  if (!node || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    node.forEach((child) => descendants(child, found))
    return found
  }
  if (node.type !== undefined) found.push(node)
  descendants(node.children, found)
  Object.values(node.props ?? {}).forEach((value) => descendants(value, found))
  return found
}

test('registers an AGENTS.md settings page that search can find', async () => {
  const definition = await loadDefinition()
  const { ctx, entries } = fakeContext()

  definition.setup(ctx)

  const page = entries.get('SettingsPage')
  assert.ok(page, 'contributes to the settings registry')
  assert.equal(page.id, 'agents-md')
  assert.equal(page.title, 'AGENTS.md')
  assert.equal(page.icon, 'file-document')
  assert.equal(page.entries[0].id, 'agents-md')
  assert.match(page.entries[0].keywords, /agents\.md/)
  assert.equal(entries.get('Style'), '.oc-agents {}', 'ships its own styles')
})

test('lists instruction files for the workspace the app is showing', async () => {
  const definition = await loadDefinition()
  const sessionDirectory = 'C:\\work\\app'
  const { ctx, entries, calls } = fakeContext({
    session: () => ({ location: { directory: sessionDirectory } }),
  })

  definition.setup(ctx)
  const page = entries.get('SettingsPage')
  const element = page.render({})
  const view = element.type(element.props)

  assert.equal(view.type, 'div')
  assert.equal(view.props.class, 'oc-agents')
  assert.ok(
    descendants(view).some((node) => node.type === 'h1' && node.children.includes('AGENTS.md')),
    'page is headed AGENTS.md',
  )

  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls[0].method, 'list')
  assert.equal(calls[0].input.directory, sessionDirectory)
  assert.equal(calls[0].options.location.directory, sessionDirectory, 'RPC is scoped to that workspace')
  assert.equal(calls.find((call) => call.method === 'agent.list')?.input.location.directory, sessionDirectory)
})

test('renders without a workspace instead of throwing', async () => {
  const definition = await loadDefinition()
  const { ctx, entries } = fakeContext()

  definition.setup(ctx)
  const page = entries.get('SettingsPage')
  const element = page.render({})
  const view = element.type(element.props)

  assert.equal(view.type, 'div')
  assert.ok(descendants(view).some((node) => node.type === 'p' && node.props.class === 'oc-agents-muted'))
})
