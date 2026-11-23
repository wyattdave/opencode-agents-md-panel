import { Rpc } from '@opencode/plugin/rpc'

/**
 * Contract between the server part (which owns filesystem access) and the
 * window bundle (which only renders). Paths are validated on the server before
 * anything is read or written, so the renderer can never name an arbitrary file.
 */
export const Agents = Rpc.define(
  /** @type {const} */ ({
    id: 'opencode-agents-md',
    events: {},
    methods: {
      list: {
        input: {
          type: 'object',
          properties: {
            directory: { type: 'string' },
            projectDirectory: { type: 'string' },
          },
          required: ['directory'],
          additionalProperties: false,
        },
        output: { type: 'object' },
      },
      read: {
        input: {
          type: 'object',
          properties: {
            directory: { type: 'string' },
            projectDirectory: { type: 'string' },
            path: { type: 'string' },
          },
          required: ['directory', 'path'],
          additionalProperties: false,
        },
        output: { type: 'object' },
      },
      write: {
        input: {
          type: 'object',
          properties: {
            directory: { type: 'string' },
            projectDirectory: { type: 'string' },
            path: { type: 'string' },
            content: { type: 'string' },
          },
          required: ['directory', 'path', 'content'],
          additionalProperties: false,
        },
        output: { type: 'object' },
      },
    },
  }),
)
