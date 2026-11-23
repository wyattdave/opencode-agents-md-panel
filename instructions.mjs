import { lstat, mkdir, open, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

/**
 * Discovery of the AGENTS.md files OpenCode loads, following the documented
 * rules: the global file first, then every AGENTS.md from the workspace toward
 * the home directory (or up to the project root for workspaces outside home).
 * A directory without AGENTS.md falls back to CLAUDE.md.
 *
 * Docs: https://opencode.ai/docs/rules
 */

const AGENTS_FILE = 'AGENTS.md'
const CLAUDE_FILE = 'CLAUDE.md'

/** Largest instruction file this plugin will read or write. */
export const MAX_CONTENT_BYTES = 512 * 1024

export function configDirectory(environment = process.env) {
  const configured = typeof environment.XDG_CONFIG_HOME === 'string' ? environment.XDG_CONFIG_HOME.trim() : ''
  const base = configured ? resolve(configured) : join(resolve(homedir()), '.config')
  return join(base, 'opencode')
}

export function normalizePath(value) {
  const path = String(value ?? '').trim()
  if (!path) throw new Error('A directory is required.')
  return resolve(path)
}

function pathKey(value) {
  const path = normalizePath(value)
  return process.platform === 'win32' ? path.toLowerCase() : path
}

export function samePath(left, right) {
  return pathKey(left) === pathKey(right)
}

export function isInside(child, parent) {
  const rest = relative(normalizePath(parent), normalizePath(child))
  return rest === '' || (rest.split(/[\\/]/)[0] !== '..' && !isAbsolute(rest))
}

/**
 * Directories searched for project instructions, nearest first, exactly as
 * OpenCode combines them. The home directory itself is never included, and a
 * project root outside home is included as the last entry.
 */
export function instructionChain(input) {
  const start = normalizePath(input.directory)
  const home = normalizePath(input.home ?? homedir())
  const insideHome = isInside(start, home)
  const project = input.projectDirectory ? normalizePath(input.projectDirectory) : ''
  const stop = insideHome ? home : project && isInside(start, project) ? project : ''
  const includeStop = Boolean(stop) && !insideHome

  const chain = []
  let current = start
  while (true) {
    const atStop = Boolean(stop) && samePath(current, stop)
    if (atStop && !includeStop) break
    chain.push(current)
    if (atStop) break
    const parent = dirname(current)
    if (parent === current) break
    if (stop && !isInside(parent, stop)) break
    current = parent
  }
  return chain
}

async function fileInfo(path) {
  try {
    const info = await lstat(path)
    if (!info.isFile()) return null
    return { size: info.size, modifiedAt: new Date(info.mtimeMs).toISOString() }
  } catch {
    return null
  }
}

async function listAgentFiles(current, home, scope) {
  // Do not follow symbolic links or Windows junctions outside the configured tree.
  let entries
  try {
    if (!samePath(await realpath(current), current)) return []
    entries = await readdir(current, { withFileTypes: true })
  } catch {
    return []
  }
  const files = []
  for (const entry of entries) {
    const path = join(current, entry.name)
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      for (const file of await listAgentFiles(path, home, scope)) files.push(file)
    } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
      const info = await fileInfo(path)
      if (info) files.push(target(path, scope, 'agent', info, home))
    }
  }
  return files
}

function displayPath(path, home) {
  const resolved = normalizePath(path)
  if (home && !samePath(resolved, home) && isInside(resolved, home)) {
    const rest = relative(normalizePath(home), resolved)
    return join('~', rest)
  }
  return resolved
}

function target(path, scope, kind, info, home) {
  return {
    id: pathKey(path),
    path: normalizePath(path),
    display: displayPath(path, home),
    scope,
    kind,
    exists: Boolean(info),
    size: info?.size ?? 0,
    modifiedAt: info?.modifiedAt ?? null,
  }
}

/**
 * Every instruction file the settings page offers for one workspace, in the
 * order OpenCode loads them. Missing files are listed only where they can be
 * created: the global AGENTS.md and the workspace's own AGENTS.md.
 */
export async function listInstructionTargets(input, environment = process.env) {
  const targets = []
  const seen = new Set()
  const home = normalizePath(input.home ?? homedir())
  const push = (entry) => {
    if (seen.has(entry.id)) return
    seen.add(entry.id)
    targets.push(entry)
  }

  const globalAgents = join(configDirectory(environment), AGENTS_FILE)
  const globalInfo = await fileInfo(globalAgents)
  if (globalInfo) {
    push(target(globalAgents, 'global', 'agents', globalInfo, home))
  } else {
    const claudeHome = join(home, '.claude', CLAUDE_FILE)
    const claudeInfo = await fileInfo(claudeHome)
    if (claudeInfo) push(target(claudeHome, 'global', 'claude', claudeInfo, home))
    push(target(globalAgents, 'global', 'agents', null, home))
  }

  const start = normalizePath(input.directory)
  for (const directory of instructionChain({ ...input, home })) {
    const agentsPath = join(directory, AGENTS_FILE)
    const agentsInfo = await fileInfo(agentsPath)
    if (agentsInfo) {
      push(target(agentsPath, 'project', 'agents', agentsInfo, home))
      continue
    }
    const claudePath = join(directory, CLAUDE_FILE)
    const claudeInfo = await fileInfo(claudePath)
    if (claudeInfo) {
      push(target(claudePath, 'project', 'claude', claudeInfo, home))
      continue
    }
    if (samePath(directory, start)) push(target(agentsPath, 'project', 'agents', null, home))
  }

  const project = input.projectDirectory && isInside(start, input.projectDirectory)
    ? normalizePath(input.projectDirectory)
    : start
  const roots = [[join(configDirectory(environment), 'agents'), 'agent-global']]
  for (let directory = start; isInside(directory, project); directory = dirname(directory)) {
    roots.push([join(directory, '.opencode', 'agents'), 'agent-project'])
    if (samePath(directory, project)) break
  }
  const extras = Array.isArray(input.extraAgentDirectories) ? input.extraAgentDirectories : []
  extras.filter((path) => typeof path === 'string' && isAbsolute(path))
    .forEach((path) => roots.push([normalizePath(path), 'agent-extra']))
  for (const [root, scope] of roots) {
    const agentFiles = await listAgentFiles(root, home, scope)
    agentFiles.sort((left, right) => left.path.localeCompare(right.path)).forEach(push)
  }

  return targets
}

async function findTarget(input, path, environment) {
  const wanted = pathKey(path)
  const targets = await listInstructionTargets(input, environment)
  return targets.find((entry) => entry.id === wanted)
}

export async function readInstructionTarget(input, environment = process.env) {
  const entry = await findTarget(input, input.path, environment)
  if (!entry) throw new Error('This file is not an instruction file OpenCode loads for that workspace.')
  if (!entry.exists) return { ...entry, content: '' }
  if (!samePath(await realpath(entry.path), entry.path)) throw new Error('Linked files cannot be edited here.')
  if (entry.size > MAX_CONTENT_BYTES) {
    throw new Error(`This file is too large to edit here (${formatBytes(entry.size)}). Open it in your editor instead.`)
  }
  const content = await readFile(entry.path, 'utf8')
  return { ...entry, content }
}

export async function writeInstructionTarget(input, environment = process.env) {
  const entry = await findTarget(input, input.path, environment)
  if (!entry) throw new Error('This file is not an instruction file OpenCode loads for that workspace.')
  if (typeof input.content !== 'string') throw new Error('File content must be text.')

  const bytes = Buffer.byteLength(input.content, 'utf8')
  if (bytes > MAX_CONTENT_BYTES) {
    throw new Error(`This file is too large to save here (${formatBytes(bytes)}). Keep it under ${formatBytes(MAX_CONTENT_BYTES)}.`)
  }

  if (!entry.exists) await mkdir(dirname(entry.path), { recursive: true })
  if (!samePath(await realpath(dirname(entry.path)), dirname(entry.path))
    || (entry.exists && !samePath(await realpath(entry.path), entry.path))) {
    throw new Error('Linked files and folders cannot be edited here.')
  }
  if (entry.exists) {
    const handle = await open(entry.path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!(await handle.stat()).isFile()) throw new Error('Only regular files can be edited.')
      await handle.writeFile(input.content, 'utf8')
      await handle.truncate(bytes)
    } finally {
      await handle.close()
    }
  } else {
    await writeFile(entry.path, input.content, { encoding: 'utf8', flag: 'wx' })
  }
  const info = await fileInfo(entry.path)
  const home = normalizePath(input.home ?? homedir())
  return target(entry.path, entry.scope, entry.kind, info, home)
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`
}

export const files = { AGENTS_FILE, CLAUDE_FILE }
