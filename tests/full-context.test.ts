import { Context, Service } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import LlmRuntime, { createUserMessage, LlmAdapter, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import * as sourcePlugin from '../src/index'
import { CLOSE_COMMAND, HISTORY_COMMAND, RUN_COMMAND } from '../src/shared'
import { setupHostSession, setupHostTools } from './host-tools-fixture'

class MemoryWorkingDirectory extends Service {
  constructor(ctx: Context) { super(ctx, 'workingDirectory') }
  get(session: { header: { cwd?: string } }) { return session.header.cwd }
  async ensure(agent: { session: { header: { cwd?: string } } }) { return agent.session.header.cwd ?? process.cwd() }
  async set(_agent: unknown, path: string) { return path }
}

async function setupRuntime(ctx: Context): Promise<void> {
  new MemoryWorkingDirectory(ctx)
  await setupHostSession(ctx as any)
  for (const service of [LlmRuntime, SessionProjectionRegistry, SystemPrompt, ToolRuntime, AgentRegistry, CommandRuntime]) {
    await ctx.plugin(service).await()
  }
  await setupHostTools(ctx as any)
  await ctx.plugin(AgentLoop).await()
}

describe('旁问复用 Agent Loop 继承完整会话', () => {
  it('父会话正在执行工具时，旁问仍携带当前轮次和已完成轮次', async () => {
    const ctx = new Context()
    try {
      await setupRuntime(ctx)
      const requests: GenerateOptions[] = []
      let parentId = ''
      let parentStep = 0
      let asked = false
      let btwResult: any
      let btwChildMessages: readonly any[] | undefined

      class Adapter extends LlmAdapter {
        async resolveModel(provider: string, model: string) { return { provider, id: model, name: model } }
        async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
          requests.push(options)
          if (options.sessionId === parentId) {
            parentStep++
            if (parentStep === 1) {
              yield { type: 'block-start', index: 0, blockType: 'text' }
              yield { type: 'block-end', index: 0, block: { type: 'text', text: '第一轮完成' } }
              yield { type: 'finish', reason: { kind: 'stop' } }
              return
            }
            if (parentStep === 2) {
              const id = ToolCallId('call-slow-1')
              yield { type: 'block-start', index: 0, blockType: 'tool-call' }
              yield { type: 'tool-call-delta', index: 0, id, name: 'slow_tool', argumentsDelta: '{}' }
              yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'slow_tool', arguments: '{}' } }
              yield { type: 'finish', reason: { kind: 'tool-calls' } }
              return
            }
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: '主任务完成' } }
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          btwChildMessages = options.messages
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '旁问回答' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      ctx.llm.registerAdapter(['test'], new Adapter())

      let parent: any
      ctx.tools.register({
        name: 'slow_tool',
        description: '慢工具',
        parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'string' }, render: (value: unknown) => [{ type: 'text', text: String(value) }] },
        execute: async () => {
          asked = true
          btwResult = await ctx.commands.execute(
            parent,
            `/${RUN_COMMAND} ${JSON.stringify({ id: 'full-context-01', question: '现在在做什么？' })}`,
            [],
            new AbortController().signal,
          )
          return '慢工具完成'
        },
      })

      await ctx.plugin(sourcePlugin).await()
      parent = await ctx.agentLoop.create(SessionId('btw-full-context-parent'), { provider: 'test', model: 'test' }, { cwd: process.cwd() })
      parentId = parent.id
      parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第一轮结论：保留完整历史' }] }))
      await parent.whenIdle()
      parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '第二轮请调用慢工具' }] }))
      await parent.whenIdle()

      expect(asked).toBe(true)
      expect(btwResult?.result).toMatchObject({ kind: 'success', text: '旁问回答' })
      expect(btwChildMessages).toBeDefined()
      const dumped = JSON.stringify(btwChildMessages)
      expect(dumped).toContain('第一轮结论：保留完整历史')
      expect(dumped).toContain('第二轮请调用慢工具')
      expect(dumped).toContain('slow_tool')
      expect(dumped).toContain('inherited by this branch')
      expect(dumped).toContain('现在在做什么')
      // 全量 seed 不应再走旧的 4k 参考文本通路。
      expect(dumped).not.toContain('still-running turn')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 20_000)

  it('后一次旁问在末尾携带前面的旁问问答，且不写回主历史', async () => {
    const ctx = new Context()
    try {
      await setupRuntime(ctx)
      const childRequests: GenerateOptions[] = []
      let parentId = ''
      class Adapter extends LlmAdapter {
        async resolveModel(provider: string, model: string) { return { provider, id: model, name: model } }
        async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
          if (options.sessionId === parentId) {
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: '主任务完成' } }
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          childRequests.push(options)
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: `旁问回答${childRequests.length}` } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      ctx.llm.registerAdapter(['test'], new Adapter())
      await ctx.plugin(sourcePlugin).await()
      const parent = await ctx.agentLoop.create(SessionId('btw-history-parent'), { provider: 'test', model: 'test' }, { cwd: process.cwd() })
      parentId = parent.id
      parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '主任务背景' }] }))
      await parent.whenIdle()

      const first = await ctx.commands.execute(parent, `/${RUN_COMMAND} ${JSON.stringify({ id: 'btw-history-01', question: '第一个旁问' })}`, [], new AbortController().signal)
      parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '主任务继续前进' }] }))
      await parent.whenIdle()
      const second = await ctx.commands.execute(parent, `/${RUN_COMMAND} ${JSON.stringify({ id: 'btw-history-02', question: '第二个旁问' })}`, [], new AbortController().signal)
      await ctx.commands.execute(parent, `/${CLOSE_COMMAND} ${JSON.stringify({ id: 'btw-history-01', forget: true })}`, [], new AbortController().signal)
      const third = await ctx.commands.execute(parent, `/${RUN_COMMAND} ${JSON.stringify({ id: 'btw-history-03', question: '第三个旁问' })}`, [], new AbortController().signal)

      expect(first?.result).toMatchObject({ kind: 'success', text: '旁问回答1' })
      expect(second?.result).toMatchObject({ kind: 'success', text: '旁问回答2' })
      expect(third?.result).toMatchObject({ kind: 'success', text: '旁问回答3' })
      expect(childRequests).toHaveLength(3)
      const firstPrompt = JSON.stringify(childRequests[0]?.messages)
      const secondPrompt = JSON.stringify(childRequests[1]?.messages)
      const thirdPrompt = JSON.stringify(childRequests[2]?.messages)
      expect(firstPrompt).not.toContain('<side-question-history>')
      expect(firstPrompt).not.toContain('send_message')
      expect(secondPrompt).toContain('<side-question-history>')
      expect(secondPrompt).toContain('主任务继续前进')
      expect(secondPrompt).toContain('第一个旁问')
      expect(secondPrompt).toContain('旁问回答1')
      expect(secondPrompt).toContain('第二个旁问')
      expect(thirdPrompt).not.toContain('第一个旁问')
      expect(thirdPrompt).toContain('第二个旁问')
      expect(thirdPrompt).toContain('旁问回答2')
      expect(thirdPrompt).toContain('第三个旁问')

      const history = await ctx.commands.execute(parent, `/${HISTORY_COMMAND}`, [], new AbortController().signal)
      const historyPayload = JSON.parse(history?.result?.text ?? '{}')
      expect(historyPayload.exchanges.map((item: { id: string }) => item.id)).toEqual(['btw-history-02', 'btw-history-03'])

      const parentLog = JSON.stringify(parent.session.deriveMessages())
      expect(parentLog).not.toContain('第一个旁问')
      expect(parentLog).not.toContain('旁问回答1')
      expect(parentLog).not.toContain('第二个旁问')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 20_000)

  it('用户明确要求时，旁问通过 send_message 把反馈送进主对话', async () => {
    const ctx = new Context()
    try {
      await setupRuntime(ctx)
      let hostSendCalls = 0
      ctx.tools.register({
        name: 'send_message',
        description: 'Send a message to an agent.',
        parameters: {
          type: 'object',
          properties: {
            agent: { type: 'string' },
            message: { type: 'string' },
          },
          required: ['agent', 'message'],
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { messageId: { type: 'string' } },
            required: ['messageId'],
          },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        execute: async () => {
          hostSendCalls++
          return { messageId: 'host-send-message' }
        },
      })

      const parentRequests: GenerateOptions[] = []
      const childRequests: GenerateOptions[] = []
      let parentId = ''
      let parentStep = 0
      let childStep = 0
      let feedbackTarget = ''
      let btwResult: any
      class Adapter extends LlmAdapter {
        async resolveModel(provider: string, model: string) { return { provider, id: model, name: model } }
        async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
          if (options.sessionId === parentId) {
            parentRequests.push(options)
            parentStep++
            if (parentStep === 1) {
              const id = ToolCallId('call-slow-feedback')
              yield { type: 'block-start', index: 0, blockType: 'tool-call' }
              yield { type: 'tool-call-delta', index: 0, id, name: 'slow_tool', argumentsDelta: '{}' }
              yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'slow_tool', arguments: '{}' } }
              yield { type: 'finish', reason: { kind: 'tool-calls' } }
              return
            }
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: '主任务完成' } }
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          childRequests.push(options)
          childStep++
          if (childStep === 1) {
            const id = ToolCallId('call-feedback-1')
            const args = JSON.stringify({ agent: feedbackTarget, message: '请把验收结论写进报告。' })
            yield { type: 'block-start', index: 0, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index: 0, id, name: 'send_message', argumentsDelta: args }
            yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'send_message', arguments: args } }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '已反馈' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      ctx.llm.registerAdapter(['test'], new Adapter())

      let parent: any
      ctx.tools.register({
        name: 'slow_tool',
        description: '慢工具',
        parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'string' }, render: (value: unknown) => [{ type: 'text', text: String(value) }] },
        execute: async () => {
          btwResult = await ctx.commands.execute(
            parent,
            `/${RUN_COMMAND} ${JSON.stringify({ id: 'feedback-01', question: '请把这条结论反馈给主对话' })}`,
            [],
            new AbortController().signal,
          )
          return '慢工具完成'
        },
      })

      await ctx.plugin(sourcePlugin).await()
      parent = await ctx.agentLoop.create(SessionId('btw-feedback-parent'), { provider: 'test', model: 'test' }, { cwd: process.cwd() })
      parentId = parent.id
      feedbackTarget = parent.session.header.id
      parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '开始主任务' }] }))
      await parent.whenIdle()

      expect(btwResult?.result).toMatchObject({ kind: 'success', text: '已反馈' })
      expect(hostSendCalls).toBe(0)
      expect(childRequests).toHaveLength(2)
      expect(JSON.stringify(childRequests[0]?.messages)).toContain(feedbackTarget)
      expect(JSON.stringify(parentRequests.at(-1)?.messages)).toContain('请把验收结论写进报告。')
      expect(JSON.stringify(parent.session.deriveMessages())).toContain('请把验收结论写进报告。')
      expect(JSON.stringify(childRequests[0]?.tools)).toBe(JSON.stringify(parentRequests[0]?.tools))
    } finally {
      await ctx.fiber.dispose()
    }
  }, 20_000)

  it('父会话首轮仍在执行时，旁问也能看到这一轮', async () => {
    const ctx = new Context()
    try {
      await setupRuntime(ctx)
      let parentId = ''
      let btwResult: any
      let btwChildMessages: readonly any[] | undefined
      class Adapter extends LlmAdapter {
        async resolveModel(provider: string, model: string) { return { provider, id: model, name: model } }
        async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
          if (options.sessionId === parentId) {
            if (!options.messages.some(message => message.role === 'tool')) {
              const id = ToolCallId('call-first-turn')
              yield { type: 'block-start', index: 0, blockType: 'tool-call' }
              yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'slow_tool', arguments: '{}' } }
              yield { type: 'finish', reason: { kind: 'tool-calls' } }
              return
            }
            yield { type: 'block-start', index: 0, blockType: 'text' }
            yield { type: 'block-end', index: 0, block: { type: 'text', text: '主任务完成' } }
            yield { type: 'finish', reason: { kind: 'stop' } }
            return
          }
          btwChildMessages = options.messages
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: '首轮旁问回答' } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      ctx.llm.registerAdapter(['test'], new Adapter())
      let parent: any
      ctx.tools.register({
        name: 'slow_tool',
        description: '慢工具',
        parameters: { type: 'object', properties: {} },
        output: { schema: { type: 'string' }, render: (value: unknown) => [{ type: 'text', text: String(value) }] },
        execute: async () => {
          btwResult = await ctx.commands.execute(
            parent,
            `/${RUN_COMMAND} ${JSON.stringify({ id: 'full-context-first-01', question: '首轮在做什么？' })}`,
            [],
            new AbortController().signal,
          )
          return '慢工具完成'
        },
      })
      await ctx.plugin(sourcePlugin).await()
      parent = await ctx.agentLoop.create(SessionId('btw-full-context-first-parent'), { provider: 'test', model: 'test' }, { cwd: process.cwd() })
      parentId = parent.id
      parent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '首轮请调用慢工具' }] }))
      await parent.whenIdle()

      expect(btwResult?.result).toMatchObject({ kind: 'success', text: '首轮旁问回答' })
      const dumped = JSON.stringify(btwChildMessages)
      expect(dumped).toContain('首轮请调用慢工具')
      expect(dumped).toContain('slow_tool')
      expect(dumped).toContain('inherited by this branch')
    } finally {
      await ctx.fiber.dispose()
    }
  }, 20_000)
})
