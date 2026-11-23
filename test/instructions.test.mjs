import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import {
  MAX_CONTENT_BYTES,
  configDirectory,
  instructionChain,
  listInstructionTargets,
  readInstructionTarget,
  writeInstructionTarget,
} from '../instructions.mjs'

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'opencode-agents-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  const environment = { XDG_CONFIG_HOME: join(home, '.config') }
  const project = join(home, 'code', 'app')
  await mkdir(join(project, 'packages', 'web'), { recursive: true })
  return { root, home, environment, project }
}

async function writeFileAt(path, content) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content, 'utf8')
}

test('global instructions load first, then the workspace toward home, nearest first', async (t) => {
  const { home, environment, project } = await sandbox(t)
  const globalPath = join(configDirectory(environment), 'AGENTS.md')
  const webPath = join(project, 'packages', 'web', 'AGENTS.md')
  const packagesPath = join(project, 'packages', 'AGENTS.md')
  const projectPath = join(project, 'AGENTS.md')

  await Promise.all([
    writeFileAt(globalPath, '# Global\n'),
    writeFileAt(webPath, '# Web\n'),
    writeFileAt(packagesPath, '# Packages\n'),
    writeFileAt(projectPath, '# App\n'),
  ])

  const targets = await listInstructionTargets(
    { directory: join(project, 'packages', 'web'), projectDirectory: project, home },
    environment,
  )

  assert.deepEqual(
    targets.map((target) => target.path),
    [globalPath, webPath, packagesPath, projectPath],
    'same order OpenCode combines them in',
  )
  assert.ok(targets.every((target) => target.exists))
  assert.equal(targets[0].scope, 'global')
  assert.ok(targets[0].display.startsWith('~'), 'global path is shortened against home')
  assert.ok(targets[0].display.endsWith('AGENTS.md'))
  assert.ok(targets[3].display.startsWith('~'))
})

test('the home directory itself is never read as a project file', async (t) => {
  const { home, environment, project } = await sandbox(t)
  await writeFileAt(join(home, 'AGENTS.md'), '# Home\n')

  const chain = instructionChain({ directory: project, projectDirectory: project, home })
  assert.deepEqual(chain, [project, join(home, 'code')], 'stops below home')

  const targets = await listInstructionTargets({ directory: project, projectDirectory: project, home }, environment)
  assert.ok(
    targets.every((target) => target.path !== join(home, 'AGENTS.md')),
    'the home AGENTS.md is not listed',
  )
})

test('a workspace outside home stops at the project root and offers a workspace file', async (t) => {
  const { root, home, environment } = await sandbox(t)
  const otherProject = join(root, 'work', 'service')
  const workspace = join(otherProject, 'src', 'api')
  await mkdir(workspace, { recursive: true })
  await writeFileAt(join(otherProject, 'AGENTS.md'), '# Service\n')

  const targets = await listInstructionTargets(
    { directory: workspace, projectDirectory: otherProject, home },
    environment,
  )
  const projectTargets = targets.filter((target) => target.scope === 'project')

  assert.deepEqual(
    projectTargets.map((target) => ({ path: target.path, exists: target.exists })),
    [
      { path: join(workspace, 'AGENTS.md'), exists: false },
      { path: join(otherProject, 'AGENTS.md'), exists: true },
    ],
  )
})

test('CLAUDE.md is listed only where AGENTS.md is missing', async (t) => {
  const { home, environment, project } = await sandbox(t)
  await writeFileAt(join(home, '.claude', 'CLAUDE.md'), '# Claude global\n')
  await writeFileAt(join(project, 'CLAUDE.md'), '# Claude project\n')

  const targets = await listInstructionTargets({ directory: project, projectDirectory: project, home }, environment)

  assert.equal(targets[0].kind, 'claude', 'global fallback is used when the global AGENTS.md is missing')
  assert.equal(targets[0].scope, 'global')
  const projectTargets = targets.filter((target) => target.scope === 'project')
  assert.equal(projectTargets[0].kind, 'claude', 'project fallback is used when that directory has no AGENTS.md')
  assert.equal(projectTargets[0].path, join(project, 'CLAUDE.md'))
})

test('reading and writing only touches instruction files OpenCode loads', async (t) => {
  const { home, environment, project } = await sandbox(t)
  const target = join(project, 'AGENTS.md')
  const input = { directory: project, projectDirectory: project, home }

  const created = await writeInstructionTarget({ ...input, path: target, content: '# App\n' }, environment)
  assert.equal(created.exists, true)
  assert.equal(await readFile(target, 'utf8'), '# App\n')

  const read = await readInstructionTarget({ ...input, path: target }, environment)
  assert.equal(read.content, '# App\n')

  await assert.rejects(
    readInstructionTarget({ ...input, path: join(project, 'src', 'app.ts') }, environment),
    /not an instruction file/,
  )
  await assert.rejects(
    writeInstructionTarget({ ...input, path: join(project, 'packages', 'AGENTS.md'), content: '# No\n' }, environment),
    /not an instruction file/,
  )
  await assert.rejects(
    writeInstructionTarget({ ...input, path: join(project, 'AGENTS.md', '..', '..', 'escape.md'), content: 'x' }, environment),
    /not an instruction file/,
  )
})

test('the global file can be created from the page', async (t) => {
  const { home, environment, project } = await sandbox(t)
  const globalPath = join(configDirectory(environment), 'AGENTS.md')
  const input = { directory: project, projectDirectory: project, home }

  const before = await readInstructionTarget({ ...input, path: globalPath }, environment)
  assert.equal(before.exists, false, 'listed as a candidate before it exists')
  assert.equal(before.content, '')

  await writeInstructionTarget({ ...input, path: globalPath, content: '# Global\n' }, environment)
  const after = await readInstructionTarget({ ...input, path: globalPath }, environment)
  assert.equal(after.exists, true)
  assert.equal(after.content, '# Global\n')
})

test('oversized files are refused instead of truncated', async (t) => {
  const { home, environment, project } = await sandbox(t)
  const target = join(project, 'AGENTS.md')
  const input = { directory: project, projectDirectory: project, home }

  await assert.rejects(
    writeInstructionTarget({ ...input, path: target, content: 'a'.repeat(MAX_CONTENT_BYTES + 1) }, environment),
    /too large/,
  )
})

test('lists nested global, project and explicitly configured extra agent Markdown files', async (t) => {
  const { root, home, environment, project } = await sandbox(t)
  const extra = join(root, 'shared-agents')
  const globalFile = join(configDirectory(environment), 'agents', 'team', 'reviewer.md')
  const projectFile = join(project, '.opencode', 'agents', 'project.md')
  const extraFile = join(extra, 'frontend-designer.md')
  const unrelatedFile = join(root, 'unrelated.md')
  await Promise.all([globalFile, projectFile, extraFile, unrelatedFile].map((path) => writeFileAt(path, '# Original\n')))
  const input = { home, directory: join(project, 'packages', 'web'), projectDirectory: project, extraAgentDirectories: [extra] }
  const targets = await listInstructionTargets(input, environment)
  assert.deepEqual(targets.filter((entry) => entry.kind === 'agent').map(({ path, scope }) => [path, scope]), [
    [globalFile, 'agent-global'], [projectFile, 'agent-project'], [extraFile, 'agent-extra'],
  ])
  assert.equal((await readInstructionTarget({ ...input, path: extraFile }, environment)).content, '# Original\n')
  await writeInstructionTarget({ ...input, path: extraFile, content: '# New\n' }, environment)
  assert.equal(await readFile(extraFile, 'utf8'), '# New\n')
  await assert.rejects(readInstructionTarget({ ...input, path: unrelatedFile }, environment), /not an instruction file/)
})
