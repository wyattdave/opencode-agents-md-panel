const plugin = require('@opencode/plugin')
const ui = require('@opencode/ui')

/**
 * @typedef {{
 *   id?: string,
 *   path: string,
 *   display: string,
 *   scope: 'global' | 'project' | 'agent-global' | 'agent-project' | 'agent-extra',
 *   kind: 'agents' | 'claude' | 'agent',
 *   exists: boolean,
 *   size: number,
 *   modifiedAt?: string | null,
 * }} InstructionFile
 *
 * @typedef {{
 *   path: string,
 *   display: string,
 *   exists: boolean,
 * }} EditingTarget
 *
 * @typedef {{
 *   id: string,
 *   description?: string,
 *   hidden?: boolean,
 *   mode?: string,
 * }} ChildAgent
 */

const RPC_ID = 'opencode-agents-md'
const PAGE_ID = 'agents-md'
const PAGE_TITLE = 'AGENTS.md'

const PAGE_COL = Object.freeze({ w: 'full', gap: 18 })
const SECTION_COL = Object.freeze({ w: 'full', gap: 8 })
const CARD_LIST = Object.freeze({
  w: 'full',
  fill: 'surface-1',
  border: 'border-weak',
  radius: 8,
  clip: true,
})
const FILE_ROW = Object.freeze({
  w: 'full',
  px: 14,
  py: 10,
  gap: 12,
  align: 'center',
  justify: 'between',
  hover: 'surface-hover',
  press: 'surface-press',
  focusable: true,
  cursor: 'pointer',
})
const FILE_ROW_SELECTED = Object.freeze({
  w: 'full',
  px: 14,
  py: 10,
  gap: 12,
  align: 'center',
  justify: 'between',
  fill: 'accent-subtle',
  hover: 'accent-subtle',
  press: 'surface-press',
  focusable: true,
  cursor: 'pointer',
})
const FILE_MAIN = Object.freeze({ grow: 1, shrink: true, minW: 0, gap: 2 })
const FILE_TITLE_ROW = Object.freeze({ gap: 6, align: 'center', wrap: true })
const GROUP_HEADING = Object.freeze({ size: 11, weight: 'semibold', color: 'text-weaker', tracking: 0.6 })
const FILE_NAME_TEXT = Object.freeze({ size: 13, weight: 'semibold', color: 'text-strong', noWrap: true })
const FILE_PATH_TEXT = Object.freeze({ size: 11, mono: true, color: 'text-weak', truncate: true })
const FILE_META_TEXT = Object.freeze({ size: 11, mono: true, color: 'text-weaker', noWrap: true })
const MUTED_TEXT = Object.freeze({ size: 12, color: 'text-weak', wrap: true })
const NOTE_TEXT = Object.freeze({ size: 11, color: 'text-weaker', wrap: true })
const ERROR_BOX = Object.freeze({
  w: 'full',
  px: 12,
  py: 9,
  fill: 'status-danger-bg',
  border: 'status-danger',
  radius: 6,
})
const ERROR_TEXT = Object.freeze({ size: 12, color: 'status-danger-strong', wrap: true })
const EDITOR_CARD = Object.freeze({
  w: 'full',
  fill: 'surface-1',
  border: 'border-base',
  radius: 8,
  clip: true,
})
const EDITOR_HEAD = Object.freeze({
  w: 'full',
  px: 14,
  py: 10,
  gap: 12,
  align: 'center',
  justify: 'between',
  fill: 'surface-2',
})
const EDITOR_FOOT = Object.freeze({
  w: 'full',
  px: 14,
  py: 10,
  gap: 12,
  align: 'center',
  justify: 'between',
  fill: 'surface-2',
})
const AGENT_ROW = Object.freeze({ w: 'full', px: 14, py: 9, gap: 2 })
const WORKSPACE_ROW = Object.freeze({ w: 'full', gap: 10, align: 'center' })
const ACTIONS_ROW = Object.freeze({ gap: 6, align: 'center' })
const LOADING_ROW = Object.freeze({ gap: 8, align: 'center', py: 6 })

const AGENT_GROUPS = [
  { scope: 'agent-global', title: 'GLOBAL AGENT DEFINITIONS' },
  { scope: 'agent-project', title: 'PROJECT AGENT DEFINITIONS' },
  { scope: 'agent-extra', title: 'EXTRA AGENT FILES (NOT REGISTERED BY THIS PANEL)' },
]

/**
 * @param {unknown} value
 */
function normalizeForCompare(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[\\/]+$/, '')
}

/**
 * @param {number} bytes
 */
function formatSize(bytes) {
  const iValue = Number(bytes) || 0
  if (iValue < 1024) return `${iValue} B`
  return `${(iValue / 1024).toFixed(iValue < 10240 ? 1 : 0)} KB`
}

/**
 * @param {InstructionFile} file
 */
function fileLabel(file) {
  if (file.kind === 'agent') return file.path.split(/[\\/]/).pop() || file.path
  return file.kind === 'claude' ? 'CLAUDE.md' : 'AGENTS.md'
}

/**
 * @param {unknown} caught
 */
function errorMessage(caught) {
  if (caught instanceof Error && caught.message) return caught.message
  return String(caught ?? 'Something went wrong.')
}

/**
 * @param {ServerResponse | null | undefined} res
 * @param {string} fallback
 */
function responseError(res, fallback) {
  if (!res) return fallback
  const oJson = res.json
  if (oJson && typeof oJson === 'object') {
    if (typeof oJson.message === 'string' && oJson.message.trim()) return oJson.message.trim()
    if (typeof oJson.error === 'string' && oJson.error.trim()) return oJson.error.trim()
    if (oJson.error && typeof oJson.error.message === 'string' && oJson.error.message.trim()) {
      return oJson.error.message.trim()
    }
  }
  if (typeof res.error === 'string' && res.error.trim()) return res.error.trim()
  if (typeof res.text === 'string' && res.text.trim()) return res.text.trim()
  return fallback
}

/**
 * @param {ServerResponse | null | undefined} res
 */
function unwrapRpcOutput(res) {
  const oBody = res?.json
  if (oBody && typeof oBody === 'object' && 'output' in oBody) return oBody.output
  return oBody
}

module.exports = plugin.defineWindow((ctx) => {
  const {
    Server,
    Sessions,
    Composer,
    Dialog,
    Toast,
    System,
    Layout,
    I18n,
  } = ctx.services

  const changed = ctx.CreateSignal()
  const oEditor = ctx.CreateEditor('')

  let sDirectory = ''
  let bManualDirectory = false
  /** @type {string[]} */
  let aProjectRoots = []
  /** @type {InstructionFile[]} */
  let aFiles = []
  /** @type {ChildAgent[]} */
  let aChildAgents = []
  let bLoading = true
  let bReading = false
  let bSaving = false
  let sError = ''
  let sAgentError = ''
  /** @type {EditingTarget | null} */
  let oEditing = null
  let sOriginal = ''
  let iLoadSeq = 0
  let bInitialized = false

  function isDirty() {
    return oEditing !== null && oEditor.Text() !== sOriginal
  }

  function activeDirectory() {
    try {
      const oRouted = Sessions.Routed()
      if (oRouted && oRouted.directory) return String(oRouted.directory)
    } catch {
      // Sessions may not have a routed session yet.
    }
    try {
      const sComposerDir = Composer.Directory()
      if (sComposerDir) return String(sComposerDir)
    } catch {
      // Composer may not be active.
    }
    try {
      const aOpen = Sessions.Open()
      for (const oSession of aOpen) {
        if (oSession && oSession.directory) return String(oSession.directory)
      }
    } catch {
      // Ignore if unavailable.
    }
    return aProjectRoots[0] || ''
  }

  function workspaceChoices() {
    /** @type {string[]} */
    const aChoices = []
    const oSeen = new Set()
    /** @param {unknown} dir */
    const add = (dir) => {
      const sValue = String(dir ?? '').trim()
      const sKey = normalizeForCompare(sValue)
      if (!sValue || oSeen.has(sKey)) return
      oSeen.add(sKey)
      aChoices.push(sValue)
    }

    add(sDirectory)
    add(activeDirectory())
    try {
      const aOpen = Sessions.Open()
      aOpen.forEach((oSession) => add(oSession?.directory))
    } catch {
      // Optional.
    }
    aProjectRoots.forEach((sRoot) => add(sRoot))
    return aChoices
  }

  /**
   * @param {string} directory
   */
  function projectRootFor(directory) {
    const sKey = normalizeForCompare(directory)
    if (!sKey) return ''
    const sMatch = aProjectRoots.find((sRoot) => {
      const sRootKey = normalizeForCompare(sRoot)
      return Boolean(sRootKey) && (sKey === sRootKey || sKey.startsWith(`${sRootKey}\\`) || sKey.startsWith(`${sRootKey}/`))
    })
    return sMatch || ''
  }

  async function fetchProjects() {
    try {
      const res = await Server.RequestAsync('GET', '/api/project')
      if (!res || !res.ok) return
      const aRaw = Array.isArray(res.json)
        ? res.json
        : Array.isArray(res.json?.data)
          ? res.json.data
          : []
      /** @type {string[]} */
      const aRoots = []
      const oSeen = new Set()
      /** @param {unknown} dir */
      const addRoot = (dir) => {
        const sValue = String(dir ?? '').trim()
        const sKey = normalizeForCompare(sValue)
        if (!sValue || oSeen.has(sKey)) return
        oSeen.add(sKey)
        aRoots.push(sValue)
      }
      aRaw.forEach((oProject) => {
        if (!oProject || typeof oProject !== 'object') return
        addRoot(oProject.canonical || oProject.worktree || oProject.directory)
        if (Array.isArray(oProject.sandboxes)) {
          oProject.sandboxes.forEach((sSandbox) => addRoot(sSandbox))
        }
      })
      aProjectRoots = aRoots
    } catch {
      // Project listing is optional; active session directory is enough.
    }
  }

  async function load() {
    const sWorkspace = sDirectory || activeDirectory()
    if (!sDirectory && sWorkspace) sDirectory = sWorkspace
    const iRequest = ++iLoadSeq

    if (!sWorkspace) {
      aFiles = []
      aChildAgents = []
      bLoading = false
      changed.Fire()
      return
    }

    bLoading = true
    sError = ''
    sAgentError = ''
    changed.Fire()

    const sProjectDir = projectRootFor(sWorkspace)
    const [oFilesResult, oAgentsResult] = await Promise.allSettled([
      Server.RpcAsync(
        RPC_ID,
        'list',
        { directory: sWorkspace, projectDirectory: sProjectDir },
        { directory: sWorkspace },
      ),
      Server.RequestAsync('GET', '/api/agent', undefined, { directory: sWorkspace }),
    ])

    if (iRequest !== iLoadSeq) return

    if (oFilesResult.status === 'fulfilled') {
      const oRes = oFilesResult.value
      if (oRes && oRes.ok) {
        const oData = unwrapRpcOutput(oRes)
        aFiles = Array.isArray(oData?.files) ? oData.files : []
      } else {
        aFiles = []
        sError = responseError(oRes, 'Could not load instruction files.')
      }
    } else {
      aFiles = []
      sError = errorMessage(oFilesResult.reason)
    }

    if (oAgentsResult.status === 'fulfilled') {
      const oRes = oAgentsResult.value
      if (oRes && oRes.ok) {
        const aRawAgents = Array.isArray(oRes.json)
          ? oRes.json
          : Array.isArray(oRes.json?.data)
            ? oRes.json.data
            : []
        aChildAgents = aRawAgents
          .filter((oAgent) => oAgent && (oAgent.mode === 'subagent' || oAgent.mode === 'all'))
          .sort((oLeft, oRight) => String(oLeft.id ?? '').localeCompare(String(oRight.id ?? '')))
      } else {
        aChildAgents = []
        sAgentError = responseError(oRes, 'Could not load registered child agents.')
      }
    } else {
      aChildAgents = []
      sAgentError = errorMessage(oAgentsResult.reason)
    }

    bLoading = false
    changed.Fire()
  }

  async function refreshAll() {
    await fetchProjects()
    if (!sDirectory) sDirectory = activeDirectory()
    await load()
  }

  async function confirmDiscard() {
    if (!isDirty()) return true
    return Dialog.ConfirmAsync({
      title: 'Discard unsaved changes?',
      body: oEditing?.display || '',
      confirmLabel: 'Discard',
      cancelLabel: 'Keep editing',
      destructive: true,
    })
  }

  /**
   * @param {InstructionFile} file
   */
  async function openFile(file) {
    if (bReading || bSaving) return
    if (!(await confirmDiscard())) return

    if (oEditing && oEditing.path === file.path) {
      oEditing = null
      sOriginal = ''
      oEditor.SetText('')
      changed.Fire()
      return
    }

    bReading = true
    sError = ''
    changed.Fire()

    try {
      const oRes = await Server.RpcAsync(
        RPC_ID,
        'read',
        {
          directory: sDirectory,
          projectDirectory: projectRootFor(sDirectory),
          path: file.path,
        },
        { directory: sDirectory },
      )
      if (!oRes || !oRes.ok) {
        throw new Error(responseError(oRes, 'Could not read instruction file.'))
      }
      const oData = unwrapRpcOutput(oRes) || {}
      const sContent = typeof oData.content === 'string' ? oData.content : ''
      oEditing = {
        path: String(oData.path || file.path),
        display: String(oData.display || oData.path || file.display),
        exists: Boolean(oData.exists),
      }
      sOriginal = sContent
      oEditor.SetText(sContent)
    } catch (caught) {
      sError = errorMessage(caught)
    } finally {
      bReading = false
      changed.Fire()
    }
  }

  async function closeEditor() {
    if (bReading || bSaving) return
    if (!(await confirmDiscard())) return
    oEditing = null
    sOriginal = ''
    oEditor.SetText('')
    changed.Fire()
  }

  async function save() {
    if (!oEditing || bSaving || !isDirty()) return
    const oTarget = oEditing
    const sSavedContent = oEditor.Text()
    bSaving = true
    sError = ''
    changed.Fire()

    try {
      const oRes = await Server.RpcAsync(
        RPC_ID,
        'write',
        {
          directory: sDirectory,
          projectDirectory: projectRootFor(sDirectory),
          path: oTarget.path,
          content: sSavedContent,
        },
        { directory: sDirectory },
      )
      if (!oRes || !oRes.ok) {
        throw new Error(responseError(oRes, 'Could not save instructions.'))
      }
      const oData = unwrapRpcOutput(oRes) || {}
      sOriginal = sSavedContent
      oEditing = {
        path: String(oData.path || oTarget.path),
        display: String(oData.display || oTarget.display),
        exists: true,
      }
      Toast.Success('Instructions saved', oEditing.display)
      await load()
    } catch (caught) {
      const sMessage = errorMessage(caught)
      sError = sMessage
      Toast.Error('Could not save instructions', sMessage)
    } finally {
      bSaving = false
      changed.Fire()
    }
  }

  /**
   * @param {string} nextDirectory
   */
  async function chooseWorkspace(nextDirectory) {
    if (!nextDirectory || nextDirectory === sDirectory) return
    if (bReading || bSaving) return
    if (!(await confirmDiscard())) return
    bManualDirectory = true
    oEditing = null
    sOriginal = ''
    oEditor.SetText('')
    sDirectory = nextDirectory
    await load()
  }

  function copyPath() {
    if (!oEditing) return
    try {
      System.CopyText(oEditing.path)
      Toast.Success('Path copied', oEditing.display)
    } catch {
      sError = 'The clipboard is unavailable. Copy the path from the editor header instead.'
      changed.Fire()
    }
  }

  function revealPath() {
    if (!oEditing) return
    try {
      System.Reveal(oEditing.path)
    } catch {
      sError = 'Could not show this file in the file manager.'
      changed.Fire()
    }
  }

  /**
   * @param {View} view
   * @param {InstructionFile[]} list
   */
  function renderFileList(view, list) {
    /** @type {(UiNode | null)[]} */
    const aRows = []
    list.forEach((oFile, iIndex) => {
      if (iIndex > 0) aRows.push(ui.divider())
      const bSelected = Boolean(oEditing && oEditing.path === oFile.path)
      aRows.push(
        ui.row(
          bSelected ? FILE_ROW_SELECTED : FILE_ROW,
          {
            key: `file:${oFile.path}`,
            selected: bSelected,
            label: `${fileLabel(oFile)} (${oFile.display})`,
            onPress: view.Handler(() => void openFile(oFile)),
          },
          [
            ui.col(FILE_MAIN, [
              ui.row(FILE_TITLE_ROW, [
                ui.text(fileLabel(oFile), FILE_NAME_TEXT),
                oFile.kind === 'claude' ? ui.badge({ text: 'fallback' }) : null,
                !oFile.exists ? ui.badge({ text: 'not created' }) : null,
              ]),
              ui.text(oFile.display, FILE_PATH_TEXT),
            ]),
            ui.text(oFile.exists ? formatSize(oFile.size) : 'Create', FILE_META_TEXT),
          ],
        ),
      )
    })
    return ui.col(CARD_LIST, aRows)
  }

  /**
   * @param {View} view
   */
  function renderEditor(view) {
    if (!oEditing) return null
    const oTarget = oEditing
    const sText = oEditor.Text()
    const bDirty = sText !== sOriginal
    const iLines = sText.split('\n').length
    const sStatus = bSaving
      ? 'Saving…'
      : bDirty
        ? 'Unsaved changes'
        : oTarget.exists
          ? 'Saved'
          : 'Not created yet'

    return ui.col(EDITOR_CARD, [
      ui.row(EDITOR_HEAD, [
        ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
          ui.text(oTarget.display, { size: 12, mono: true, weight: 'semibold', color: 'text-strong', wrap: true }),
          ui.text(sStatus, { size: 11, color: bDirty ? 'accent' : 'text-weak' }),
        ]),
        ui.row(ACTIONS_ROW, [
          ui.iconButton({
            icon: 'copy',
            label: 'Copy file path',
            help: 'Copy file path',
            onPress: view.Handler(() => copyPath()),
          }),
          ui.iconButton({
            icon: 'folder',
            label: 'Show in folder',
            help: 'Show in folder',
            onPress: view.Handler(() => revealPath()),
          }),
        ]),
      ]),
      ui.divider(),
      ui.field({
        key: `editor:${oTarget.path}`,
        editor: oEditor,
        multiline: true,
        mono: true,
        lineNumbers: true,
        w: 'full',
        minH: 260,
        readOnly: bSaving,
        label: `Contents of ${oTarget.display}`,
        placeholder: '# Project instructions\n',
        onSubmit: view.Handler(() => void save()),
      }),
      ui.divider(),
      ui.row(EDITOR_FOOT, [
        ui.text(`${iLines} lines · ${sText.length} characters`, NOTE_TEXT),
        ui.row(ACTIONS_ROW, [
          ui.button({
            text: 'Close',
            variant: 'neutral',
            size: 'small',
            disabled: bReading || bSaving,
            onPress: view.Handler(() => void closeEditor()),
          }),
          ui.button({
            text: oTarget.exists ? 'Save changes' : 'Create file',
            variant: 'contrast',
            size: 'small',
            loading: bSaving,
            disabled: !bDirty || bSaving,
            help: 'Save changes (Mod+Enter)',
            onPress: view.Handler(() => void save()),
          }),
        ]),
      ]),
    ])
  }

  /**
   * @param {View} view
   */
  function renderChildAgents(view) {
    void view
    if (sAgentError) {
      return ui.box(ERROR_BOX, [ui.text(sAgentError, ERROR_TEXT)])
    }
    if (aChildAgents.length === 0) {
      return ui.text('No child agents registered.', MUTED_TEXT)
    }
    /** @type {(UiNode | null)[]} */
    const aRows = []
    aChildAgents.forEach((oAgent, iIndex) => {
      if (iIndex > 0) aRows.push(ui.divider())
      aRows.push(
        ui.col(AGENT_ROW, [
          ui.row(FILE_TITLE_ROW, [
            ui.text(oAgent.id, FILE_NAME_TEXT),
            oAgent.hidden ? ui.badge({ text: 'hidden' }) : null,
          ]),
          oAgent.description ? ui.text(oAgent.description, MUTED_TEXT) : null,
        ]),
      )
    })
    return ui.col(CARD_LIST, aRows)
  }

  ctx.BindHotState(
    () => ({
      directory: sDirectory,
      manualDirectory: bManualDirectory,
      editing: oEditing,
      original: sOriginal,
    }),
    (oState) => {
      if (!oState || typeof oState !== 'object') return
      if (typeof oState.directory === 'string') sDirectory = oState.directory
      if (typeof oState.manualDirectory === 'boolean') bManualDirectory = oState.manualDirectory
      if (oState.editing && typeof oState.editing.path === 'string') oEditing = oState.editing
      if (typeof oState.original === 'string') sOriginal = oState.original
    },
  )

  oEditor.Changed.Connect(() => {
    changed.Fire()
  })

  Sessions.RoutedChanged.Connect((oSession) => {
    const sNext = oSession?.directory ? String(oSession.directory) : ''
    if (!sNext) return
    if (!sDirectory || (!bManualDirectory && !isDirty() && sNext !== sDirectory)) {
      sDirectory = sNext
      oEditing = null
      sOriginal = ''
      oEditor.SetText('')
      task.spawn(() => void load())
    }
  })

  ctx.AddCommand({
    id: 'open',
    title: 'AGENTS.md: Open settings',
    run: () => {
      Layout.OpenSettings(PAGE_ID)
    },
  })

  ctx.AddSettingsPage({
    id: PAGE_ID,
    title: I18n.T('title') || PAGE_TITLE,
    description: I18n.T('description') || 'Workspace instructions, registered child agents, and editable Markdown definitions.',
    icon: 'file-document',
    entries: [
      {
        id: PAGE_ID,
        title: PAGE_TITLE,
        description: 'View instruction files, child agents, and Markdown agent definitions.',
        keywords: 'agents agents.md subagents child agents claude claude.md instructions rules memory global project',
      },
    ],
    renderActions: (view) =>
      ui.iconButton({
        icon: 'outline-rotate-clockwise',
        label: 'Reload instruction files',
        help: 'Reload instruction files',
        disabled: bLoading,
        onPress: view.Handler(() => void refreshAll()),
      }),
    render: (view) => {
      if (!bInitialized) {
        bInitialized = true
        task.spawn(() => void refreshAll())
      }

      const aChoices = workspaceChoices()
      const sVersion = `${changed.Version()}:${oEditor.Version()}:${aChoices.join('|')}`

      return view.Memo('agents-md-page', sVersion, () => {
        const aGlobal = aFiles.filter((oFile) => oFile.scope === 'global')
        const aProject = aFiles.filter((oFile) => oFile.scope === 'project')

        return ui.col(PAGE_COL, [
          aChoices.length > 1
            ? ui.row(WORKSPACE_ROW, [
                ui.text('Workspace', { size: 12, color: 'text-weak', noWrap: true }),
                ui.select({
                  w: 'full',
                  grow: 1,
                  value: sDirectory,
                  disabled: bReading || bSaving,
                  label: 'Workspace',
                  options: aChoices.map((sOption) => ({ value: sOption, label: sOption })),
                  onChange: view.Handler((oEvent) => {
                    if (oEvent && typeof oEvent.value === 'string') {
                      void chooseWorkspace(oEvent.value)
                    }
                  }),
                }),
              ])
            : null,

          sError ? ui.box(ERROR_BOX, [ui.text(sError, ERROR_TEXT)]) : null,

          bLoading
            ? ui.row(LOADING_ROW, [
                ui.loader({ size: 14 }),
                ui.text('Reading instruction files…', MUTED_TEXT),
              ])
            : ui.col(PAGE_COL, [
                aFiles.length === 0
                  ? ui.text(
                      sDirectory
                        ? 'No instruction files apply to this workspace yet.'
                        : 'Open a project, or pick a workspace, to see its instruction files.',
                      MUTED_TEXT,
                    )
                  : ui.col(PAGE_COL, [
                      aGlobal.length > 0
                        ? ui.col(SECTION_COL, [
                            ui.text('GLOBAL', GROUP_HEADING),
                            renderFileList(view, aGlobal),
                          ])
                        : null,
                      aProject.length > 0
                        ? ui.col(SECTION_COL, [
                            ui.text('PROJECT', GROUP_HEADING),
                            renderFileList(view, aProject),
                          ])
                        : null,
                    ]),

                sDirectory
                  ? ui.col(PAGE_COL, [
                      ui.col(SECTION_COL, [
                        ui.text('REGISTERED CHILD AGENTS', GROUP_HEADING),
                        renderChildAgents(view),
                      ]),
                      ...AGENT_GROUPS.map((oGroup) => {
                        const aGroupFiles = aFiles.filter((oFile) => oFile.scope === oGroup.scope)
                        if (aGroupFiles.length === 0) return null
                        return ui.col(SECTION_COL, [
                          ui.text(oGroup.title, GROUP_HEADING),
                          renderFileList(view, aGroupFiles),
                        ])
                      }),
                    ])
                  : null,
              ]),

          renderEditor(view),

          ui.divider(),
          ui.text(
            'Edit a file and save it: OpenCode picks up global and upward-discovered AGENTS.md changes before the next request. Files added below the workspace load when the agent reads that area, so start a new session for a brand-new nested file.',
            NOTE_TEXT,
          ),
        ])
      })
    },
  })
})
