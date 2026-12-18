import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))

function createSignal() {
  let iVersion = 0
  const aListeners = []
  return {
    Version: () => iVersion,
    Fire: (...args) => {
      iVersion += 1
      aListeners.forEach((fn) => fn(...args))
    },
    Connect: (fn) => {
      aListeners.push(fn)
      return { Disconnect: () => {} }
    },
    Once: (fn) => {
      const wrapped = (...args) => fn(...args)
      aListeners.push(wrapped)
      return { Disconnect: () => {} }
    },
    Wait: async () => [],
  }
}

function createEditor(initial = '') {
  let sText = String(initial)
  let iVersion = 0
  const oChanged = createSignal()
  return {
    Text: () => sText,
    SetText: (next) => {
      sText = String(next)
      iVersion += 1
      oChanged.Fire(sText)
    },
    Version: () => iVersion,
    Focus: () => {},
    Blur: () => {},
    SelectAll: () => {},
    Focused: () => false,
    Changed: oChanged,
    Submitted: createSignal(),
    FocusChanged: createSignal(),
    KeyPressed: createSignal(),
  }
}

function fakeUi() {
  const node = (kind) => (...args) => ({ kind, args })
  return {
    box: node('box'),
    row: node('row'),
    col: node('col'),
    text: node('text'),
    badge: node('badge'),
    button: node('button'),
    iconButton: node('iconButton'),
    select: node('select'),
    loader: node('loader'),
    divider: node('divider'),
    field: node('field'),
    hex: (c) => c,
  }
}

async function loadWindowSetup() {
  const sSource = await readFile(join(here, '..', 'gui', 'init.js'), 'utf8')
  const oModule = { exports: {} }
  const aTasks = []
  const oContext = {
    module: oModule,
    exports: oModule.exports,
    console,
    task: {
      spawn: (fn, ...args) => {
        const p = Promise.resolve().then(() => fn(...args))
        aTasks.push(p)
        return { cancel: () => {} }
      },
      defer: (fn, ...args) => {
        const p = Promise.resolve().then(() => fn(...args))
        aTasks.push(p)
        return { cancel: () => {} }
      },
    },
    require: (sName) => {
      if (sName === '@opencode/plugin') {
        return {
          contract: '1.20',
          defineWindow: (setup) => setup,
        }
      }
      if (sName === '@opencode/ui') return fakeUi()
      throw new Error(`Unexpected module: ${sName}`)
    },
  }

  vm.runInNewContext(sSource, oContext, { filename: 'gui/init.js' })
  return {
    setup: oModule.exports,
    flushTasks: async () => {
      await Promise.allSettled(aTasks.splice(0))
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

function fakeContext(overrides = {}) {
  const aSettingsPages = []
  const aCommands = []
  const aCalls = []
  const aFiles = overrides.files ?? [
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

  const oServices = {
    Server: {
      RpcAsync: async (rpcId, method, input, options) => {
        aCalls.push({ kind: 'rpc', rpcId, method, input, options })
        if (method === 'list') {
          return { ok: true, status: 200, text: '', json: { output: { workspace: input.directory, files: aFiles } } }
        }
        if (method === 'read') {
          const oFile = aFiles.find((candidate) => candidate.path === input.path)
          return { ok: true, status: 200, text: '', json: { output: { ...oFile, content: '# Hello\n' } } }
        }
        if (method === 'write') {
          return { ok: true, status: 200, text: '', json: { output: { ...aFiles[0], exists: true } } }
        }
        return { ok: false, status: 404, text: 'Not found', error: 'Not found' }
      },
      RequestAsync: async (method, path, body, options) => {
        aCalls.push({ kind: 'request', method, path, body, options })
        if (path === '/api/project') {
          return { ok: true, status: 200, text: '', json: overrides.projects ?? [] }
        }
        if (path === '/api/agent') {
          return {
            ok: true,
            status: 200,
            text: '',
            json: {
              data: [
                { id: 'frontend-designer', mode: 'subagent', hidden: false },
                { id: 'general', mode: 'subagent', hidden: false },
                { id: 'build', mode: 'primary', hidden: false },
              ],
            },
          }
        }
        return { ok: false, status: 404, text: 'Not found', error: 'Not found' }
      },
    },
    Sessions: {
      Routed: overrides.routed ?? (() => null),
      Open: overrides.open ?? (() => []),
      RoutedChanged: createSignal(),
    },
    Composer: {
      Directory: overrides.composerDirectory ?? (() => ''),
    },
    Dialog: {
      ConfirmAsync: async () => true,
    },
    Toast: {
      Success: () => ({}),
      Error: () => ({}),
      Info: () => ({}),
    },
    System: {
      CopyText: () => {},
      Reveal: () => {},
    },
    Layout: {
      OpenSettings: () => {},
    },
    I18n: {
      T: (key) => ({ title: 'AGENTS.md', description: 'View instruction files, child agents, and Markdown agent definitions.' })[key] ?? key,
    },
  }

  const oCtx = {
    id: 'opencode-agents-md',
    half: 'window',
    contract: '1.20',
    options: {},
    services: oServices,
    GetService: (name) => oServices[name],
    CreateSignal: createSignal,
    CreateEditor: createEditor,
    BindHotState: () => {},
    AddSettingsPage: (spec) => {
      aSettingsPages.push(spec)
      return { Dispose: () => {} }
    },
    AddCommand: (spec) => {
      aCommands.push(spec)
      return { Dispose: () => {} }
    },
  }

  const oView = {
    dark: true,
    reducedMotion: false,
    Memo: (_key, _version, build) => build(),
    Handler: (fn) => fn,
  }

  return { ctx: oCtx, view: oView, settingsPages: aSettingsPages, commands: aCommands, calls: aCalls, files: aFiles }
}

function collectTexts(node, found = []) {
  if (!node) return found
  if (Array.isArray(node)) {
    node.forEach((child) => collectTexts(child, found))
    return found
  }
  if (typeof node === 'object') {
    if (node.kind === 'text' && typeof node.args?.[0] === 'string') {
      found.push(node.args[0])
    }
    if (Array.isArray(node.args)) {
      node.args.forEach((arg) => collectTexts(arg, found))
    }
  }
  return found
}

test('registers an AGENTS.md settings page and open command', async () => {
  const { setup } = await loadWindowSetup()
  const { ctx, settingsPages, commands } = fakeContext()

  setup(ctx)

  assert.equal(settingsPages.length, 1, 'contributes one settings page')
  const page = settingsPages[0]
  assert.equal(page.id, 'agents-md')
  assert.equal(page.title, 'AGENTS.md')
  assert.equal(page.icon, 'file-document')
  assert.equal(page.entries[0].id, 'agents-md')
  assert.match(page.entries[0].keywords, /agents\.md/)
  assert.equal(commands.length, 1)
  assert.equal(commands[0].id, 'open')
})

test('lists instruction files and child agents for the routed workspace', async () => {
  const { setup, flushTasks } = await loadWindowSetup()
  const sSessionDir = 'C:\\work\\app'
  const { ctx, view, settingsPages, calls } = fakeContext({
    routed: () => ({ id: 'ses_1', directory: sSessionDir }),
  })

  setup(ctx)
  const page = settingsPages[0]
  page.render(view, {})
  await flushTasks()

  const oRpcCall = calls.find((c) => c.kind === 'rpc' && c.method === 'list')
  assert.ok(oRpcCall, 'calls RPC list')
  assert.equal(oRpcCall.rpcId, 'opencode-agents-md')
  assert.equal(oRpcCall.input.directory, sSessionDir)
  assert.equal(oRpcCall.options.directory, sSessionDir, 'RPC is scoped to that workspace')

  const oAgentCall = calls.find((c) => c.kind === 'request' && c.path === '/api/agent')
  assert.ok(oAgentCall, 'fetches workspace agents')
  assert.equal(oAgentCall.options.directory, sSessionDir)

  const tree = page.render(view, {})
  const texts = collectTexts(tree)
  assert.ok(texts.includes('GLOBAL'))
  assert.ok(texts.includes('PROJECT'))
  assert.ok(texts.includes('REGISTERED CHILD AGENTS'))
  assert.ok(texts.includes('frontend-designer'))
  assert.ok(texts.includes('general'))
  assert.ok(!texts.includes('build'), 'primary agents are excluded from child agents')
})

test('renders cleanly without a workspace instead of throwing', async () => {
  const { setup, flushTasks } = await loadWindowSetup()
  const { ctx, view, settingsPages } = fakeContext()

  setup(ctx)
  const page = settingsPages[0]
  page.render(view, {})
  await flushTasks()

  const tree = page.render(view, {})
  const texts = collectTexts(tree)
  assert.ok(texts.some((t) => /Open a project, or pick a workspace/.test(t)))
})
