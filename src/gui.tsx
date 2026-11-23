import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { Plugin, SettingsPage, Style } from '@opencode/plugin/gui'
import { Agents } from '../rpc.mjs'
import css from './panel.css?inline'

const PAGE_ID = 'agents-md'
const PAGE_TITLE = 'AGENTS.md'

type InstructionFile = {
  path: string
  display: string
  scope: 'global' | 'project' | 'agent-global' | 'agent-project' | 'agent-extra'
  kind: 'agents' | 'claude' | 'agent'
  exists: boolean
  size: number
}

type Editing = {
  path: string
  display: string
  exists: boolean
}

export default Plugin.define({
  i18n: {
    en: {
      title: PAGE_TITLE,
      description: 'View instruction files, child agents, and Markdown agent definitions.',
    },
  },
  setup(ctx) {
    ctx.add(Style, css)
    ctx.add(SettingsPage, {
      id: PAGE_ID,
      get title() {
        return ctx.t('title')
      },
      icon: 'file-document',
      get entries() {
        return [
          {
            id: PAGE_ID,
            title: ctx.t('title'),
            description: ctx.t('description'),
            keywords: 'agents agents.md subagents child agents claude claude.md instructions rules memory global project',
          },
        ]
      },
      render: () => <AgentsPage ctx={ctx} />,
    })
  },
})

/** The desktop app's own server, which runs this plugin's server half. */
function builtinServer(ctx: any) {
  try {
    const servers = (ctx.servers?.list?.() ?? []).map((id: string) => ctx.servers.get(id)).filter(Boolean)
    return servers.find((server: any) => server.builtin) ?? servers.find((server: any) => server.local) ?? servers[0]
  } catch {
    return undefined
  }
}

function normalizeForCompare(value: string) {
  return String(value ?? '').trim().toLowerCase().replace(/[\\/]+$/, '')
}

/** The workspace the app is showing, falling back to the server's default location. */
function activeDirectory(ctx: any) {
  const sessionDirectory = ctx.sessions?.current?.()?.location?.directory
  if (sessionDirectory) return String(sessionDirectory)
  try {
    return String(builtinServer(ctx)?.data?.location?.default?.()?.directory ?? '')
  } catch {
    return ''
  }
}

function workspaceChoices(ctx: any) {
  const choices: string[] = []
  const seen = new Set<string>()
  const add = (directory: unknown) => {
    const value = String(directory ?? '').trim()
    const key = normalizeForCompare(value)
    if (!value || seen.has(key)) return
    seen.add(key)
    choices.push(value)
  }

  add(activeDirectory(ctx))
  try {
    const projects = builtinServer(ctx)?.data?.project?.list?.() ?? []
    projects.forEach((project: any) => add(project.worktree))
  } catch {
    // Project data is optional: the active session's workspace is enough.
  }
  return choices
}

/** The project root that holds a workspace, used to stop instruction discovery. */
function projectRootFor(ctx: any, directory: string) {
  const key = normalizeForCompare(directory)
  if (!key) return ''
  try {
    const projects = builtinServer(ctx)?.data?.project?.list?.() ?? []
    const match = projects.find((project: any) => {
      const root = normalizeForCompare(project.worktree)
      return Boolean(root) && (key === root || key.startsWith(`${root}\\`) || key.startsWith(`${root}/`))
    })
    return match?.worktree ? String(match.worktree) : ''
  } catch {
    return ''
  }
}

function errorMessage(caught: unknown) {
  if (caught instanceof Error && caught.message) return caught.message
  return String(caught ?? 'Something went wrong.')
}

function AgentsPage(props: { ctx: any }) {
  const [directory, setDirectory] = createSignal(activeDirectory(props.ctx))
  const [files, setFiles] = createSignal<InstructionFile[]>([])
  const [loading, setLoading] = createSignal(true)
  const [reading, setReading] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal('')
  const [agentError, setAgentError] = createSignal('')
  const [childAgents, setChildAgents] = createSignal<{ id: string; description?: string; hidden: boolean }[]>([])
  const [editing, setEditing] = createSignal<Editing | null>(null)
  const [content, setContent] = createSignal('')
  const [original, setOriginal] = createSignal('')

  const choices = createMemo(() => workspaceChoices(props.ctx))
  const dirty = () => content() !== original()
  const projectDirectory = () => projectRootFor(props.ctx, directory())

  const call = (method: 'list' | 'read' | 'write', input: Record<string, unknown>) => {
    const client = props.ctx.client
    return client.rpc(Agents)[method](input, { location: { directory: directory() } })
  }

  const globalFiles = () => files().filter((file) => file.scope === 'global')
  const projectFiles = () => files().filter((file) => file.scope === 'project')

  let iLoad = 0
  const load = async () => {
    const workspace = directory()
    const iRequest = ++iLoad
    if (!workspace) {
      setFiles([])
      setChildAgents([])
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    setAgentError('')
    const [oFiles, oAgents] = await Promise.allSettled([
      call('list', { directory: workspace, projectDirectory: projectDirectory() }),
      Promise.resolve().then(() => props.ctx.client.agent.list({ location: { directory: workspace } })),
    ])
    if (iRequest !== iLoad) return
    setFiles(oFiles.status === 'fulfilled' ? oFiles.value?.files ?? [] : [])
    if (oFiles.status === 'rejected') setError(errorMessage(oFiles.reason))
    setChildAgents(oAgents.status === 'fulfilled'
      ? oAgents.value.data.filter((agent) => agent.mode === 'subagent' || agent.mode === 'all')
        .sort((left, right) => left.id.localeCompare(right.id))
      : [])
    if (oAgents.status === 'rejected') setAgentError(errorMessage(oAgents.reason))
    setLoading(false)
  }

  const confirmDiscard = async () => {
    if (!dirty()) return true
    const current = editing()
    return props.ctx.dialogs.confirm({
      title: 'Discard unsaved changes?',
      description: current?.display ?? '',
      confirm: 'Discard',
      cancel: 'Keep editing',
      danger: true,
    })
  }

  const openFile = async (file: InstructionFile) => {
    if (reading() || saving() || !(await confirmDiscard())) return
    if (editing()?.path === file.path) {
      setEditing(null)
      setContent('')
      setOriginal('')
      return
    }
    setReading(true)
    setError('')
    try {
      const result = await call('read', {
        directory: directory(),
        projectDirectory: projectDirectory(),
        path: file.path,
      })
      setEditing({ path: result.path, display: result.display ?? result.path, exists: Boolean(result.exists) })
      setContent(result.content ?? '')
      setOriginal(result.content ?? '')
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setReading(false)
    }
  }

  const closeEditor = async () => {
    if (reading() || saving() || !(await confirmDiscard())) return
    setEditing(null)
    setContent('')
    setOriginal('')
  }

  const save = async () => {
    const current = editing()
    if (!current || saving() || !dirty()) return
    const savedContent = content()
    setSaving(true)
    setError('')
    try {
      const result = await call('write', {
        directory: directory(),
        projectDirectory: projectDirectory(),
        path: current.path,
        content: savedContent,
      })
      setOriginal(savedContent)
      setEditing({ path: result.path, display: result.display ?? current.display, exists: true })
      props.ctx.toast.show({ title: 'Instructions saved', description: current.display, variant: 'success' })
      await load()
    } catch (caught) {
      const message = errorMessage(caught)
      setError(message)
      props.ctx.toast.show({ title: 'Could not save instructions', description: message, variant: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const chooseWorkspace = async (next: string) => {
    if (!next || next === directory()) return
    if (reading() || saving() || !(await confirmDiscard())) return
    setEditing(null)
    setContent('')
    setOriginal('')
    setDirectory(next)
  }

  const copyPath = async () => {
    const current = editing()
    if (!current) return
    try {
      await props.ctx.system.copy(current.path)
      props.ctx.toast.show({ title: 'Path copied', description: current.display, variant: 'success' })
    } catch {
      setError('The clipboard is unavailable. Copy the path from the editor header instead.')
    }
  }

  const revealPath = async () => {
    const current = editing()
    if (!current || !props.ctx.desktop) return
    try {
      await props.ctx.desktop.reveal(current.path)
    } catch {
      setError('Could not show this file in the file manager.')
    }
  }

  createEffect(() => {
    const options = choices()
    if (options.length && !directory()) setDirectory(options[0])
  })

  createEffect(() => {
    directory()
    untrack(() => void load())
  })

  return (
    <div class="oc-agents">
      <header class="oc-agents-head">
        <div>
          <h1>{PAGE_TITLE}</h1>
          <p>Workspace instructions, registered child agents, and editable Markdown definitions.</p>
        </div>
        <props.ctx.ui.IconButton
          icon="outline-rotate-clockwise"
          label="Reload instruction files"
          busy={loading()}
          onClick={() => void load()}
        />
      </header>

      <Show when={choices().length > 1}>
        <label class="oc-agents-workspace">
          <span>Workspace</span>
          <select disabled={reading() || saving()} onChange={(event) => {
            const next = event.currentTarget.value
            event.currentTarget.value = directory()
            void chooseWorkspace(next)
          }}>
            <For each={choices()}>
              {(option) => (
                <option value={option} selected={option === directory()}>
                  {option}
                </option>
              )}
            </For>
          </select>
        </label>
      </Show>

      <Show when={error()}>
        <p class="oc-agents-error" role="alert">
          {error()}
        </p>
      </Show>

      <Show
        when={!loading()}
        fallback={
          <p class="oc-agents-muted oc-agents-loading" role="status">
            <props.ctx.ui.Loader /> Reading instruction files…
          </p>
        }
      >
        <Show
          when={files().length > 0}
          fallback={
            <p class="oc-agents-muted">
              {directory()
                ? 'No instruction files apply to this workspace yet.'
                : 'Open a project, or pick a workspace, to see its instruction files.'}
            </p>
          }
        >
          <section class="oc-agents-group" aria-labelledby="oc-agents-global">
            <h2 id="oc-agents-global">Global</h2>
            <FileList files={globalFiles()} editing={editing} reading={reading} openFile={openFile} />
          </section>

          <section class="oc-agents-group" aria-labelledby="oc-agents-project">
            <h2 id="oc-agents-project">Project</h2>
            <FileList files={projectFiles()} editing={editing} reading={reading} openFile={openFile} />
          </section>
        </Show>

        <Show when={directory()}>
          <section class="oc-agents-group">
            <h2>Registered child agents</h2>
            <Show when={!agentError()} fallback={<p role="alert">{agentError()}</p>}>
              <Show when={childAgents().length} fallback={<p class="oc-agents-muted">No child agents registered.</p>}>
                <ul>
                  <For each={childAgents()}>
                    {(agent) => <li><strong>{agent.id}</strong>{agent.hidden ? ' (hidden)' : ''}{agent.description ? ` — ${agent.description}` : ''}</li>}
                  </For>
                </ul>
              </Show>
            </Show>
          </section>
          <For each={[
            { scope: 'agent-global', title: 'Global agent definitions' },
            { scope: 'agent-project', title: 'Project agent definitions' },
            { scope: 'agent-extra', title: 'Extra agent files (not registered by this panel)' },
          ]}>
            {(group) => {
              const groupFiles = () => files().filter((file) => file.scope === group.scope)
              return <Show when={groupFiles().length}>
                <section class="oc-agents-group">
                  <h2>{group.title}</h2>
                  <FileList files={groupFiles()} editing={editing} reading={reading} openFile={openFile} />
                </section>
              </Show>
            }}
          </For>
        </Show>
      </Show>

      <Show when={editing()}>
        {(target) => (
          <section class="oc-agents-editor" aria-label={`Editing ${target().display}`}>
            <header class="oc-agents-editor-head">
              <div>
                <strong>{target().display}</strong>
                <span class="oc-agents-status" role="status">
                  {saving() ? 'Saving…' : dirty() ? 'Unsaved changes' : target().exists ? 'Saved' : 'Not created yet'}
                </span>
              </div>
              <div class="oc-agents-editor-actions">
                <props.ctx.ui.IconButton icon="copy" label="Copy file path" onClick={() => void copyPath()} />
                <Show when={props.ctx.desktop}>
                  <props.ctx.ui.IconButton icon="folder" label="Show in folder" onClick={() => void revealPath()} />
                </Show>
              </div>
            </header>

            <textarea
              class="oc-agents-text"
              aria-label={`Contents of ${target().display}`}
              spellcheck={false}
              value={content()}
              onInput={(event: any) => setContent(event.currentTarget.value)}
              onKeyDown={(event: any) => {
                if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 's') {
                  event.preventDefault()
                  void save()
                }
              }}
            />

            <footer class="oc-agents-editor-foot">
              <span class="oc-agents-muted">
                {content().split('\n').length} lines · {content().length} characters
              </span>
              <div class="oc-agents-editor-buttons">
                <props.ctx.ui.Button onClick={() => void closeEditor()}>Close</props.ctx.ui.Button>
                <props.ctx.ui.Button
                  variant="contrast"
                  busy={saving()}
                  disabled={!dirty() || saving()}
                  onClick={() => void save()}
                >
                  {target().exists ? 'Save changes' : 'Create file'}
                </props.ctx.ui.Button>
              </div>
            </footer>
          </section>
        )}
      </Show>

      <footer class="oc-agents-note">
        Edit a file and save it: OpenCode picks up global and upward-discovered AGENTS.md changes before the next request.
        Files added below the workspace load when the agent reads that area, so start a new session for a brand-new nested file.
      </footer>
    </div>
  )
}

function FileList(props: {
  files: InstructionFile[]
  editing: () => Editing | null
  reading: () => boolean
  openFile: (file: InstructionFile) => Promise<void>
}) {
  return (
    <ul class="oc-agents-files">
      <For each={props.files}>
        {(file) => (
          <li>
            <button
              type="button"
              class="oc-agents-file"
              aria-expanded={props.editing()?.path === file.path}
              aria-busy={props.reading() && props.editing()?.path === file.path}
              onClick={() => void props.openFile(file)}
            >
              <span class="oc-agents-file-main">
                <span class="oc-agents-file-name">
                  {file.kind === 'agent' ? file.path.split(/[\\/]/).pop() : file.kind === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'}
                  <Show when={file.kind === 'claude'}>
                    <span class="oc-agents-badge">fallback</span>
                  </Show>
                  <Show when={!file.exists}>
                    <span class="oc-agents-badge oc-agents-badge-new">not created</span>
                  </Show>
                </span>
                <span class="oc-agents-file-path">{file.display}</span>
              </span>
              <span class="oc-agents-file-meta">{file.exists ? formatSize(file.size) : 'Create'}</span>
            </button>
          </li>
        )}
      </For>
    </ul>
  )
}

function formatSize(bytes: number) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`
}
