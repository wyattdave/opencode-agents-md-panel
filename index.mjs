import { Plugin } from '@opencode/plugin'
import { Agents } from './rpc.mjs'
import { listInstructionTargets, readInstructionTarget, writeInstructionTarget } from './instructions.mjs'

/**
 * Derive file discovery from the RPC location and server-side plugin options,
 * not from paths supplied as discovery roots by the renderer.
 */
export default Plugin.define({
  id: 'opencode-agents-md',
  async setup(ctx) {
    const scoped = (input) => ({
      path: input.path,
      content: input.content,
      directory: ctx.location.directory,
      projectDirectory: ctx.location.project.directory,
      extraAgentDirectories: ctx.options?.extraAgentDirectories,
    })
    await ctx.rpc.register(Agents, {
      list: async () => ({ workspace: ctx.location.directory, files: await listInstructionTargets(scoped({})) }),
      read: async (input) => readInstructionTarget(scoped(input)),
      write: async (input) => writeInstructionTarget(scoped(input)),
    })
  },
})
