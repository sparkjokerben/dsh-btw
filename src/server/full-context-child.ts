import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ContentBlock } from '@deepseek-ai/dsh-llm'
import {
  buildForkSeed,
  SessionId,
  SessionLogOffset,
  SessionSeq,
  type SessionEvent,
} from '@deepseek-ai/dsh-session'
import type { SessionData } from '@deepseek-ai/dsh-session-data'
import {
  appendDelegatedPolicyOverrides,
  applyChildComposition,
  captureDelegatedPolicyOverrides,
  childSessionMeta,
  finalAssistantOutput,
  resolveChildAgentOptions,
  resolveChildDepth,
} from '@deepseek-ai/dsh-subagent'
import type { AnswerOnlyGuard } from './tool-guard'
import { installFeedbackTool } from './feedback-tool'
import { formatSideHistory, type SideExchange } from './side-history'

export interface ChildResult {
  stopReason: string
  output: readonly ContentBlock[]
}

export interface ChildRun {
  result: Promise<ChildResult>
  dispose(): Promise<void>
}

export interface FullContextChildInput {
  ctx: Context
  parent: Agent
  childId: SessionId
  /** 旁问前缀与工具权限说明；历史、反馈提示和当前问题由这里按顺序追加。 */
  prompt: string
  question: string
  history: readonly SideExchange[]
  feedbackHint?: string
  maxTokens?: number
  signal: AbortSignal
  guard: AnswerOnlyGuard
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('side question cancelled')
}

function turnEndReason(event: SessionEvent): string {
  return event.type === 'turn/end' ? event.data.reason.kind : 'error'
}

type ChildSetup = (childCtx: Context, child: Agent) => void | Promise<void>

interface DataStartOptions {
  mode: 'create'
  agentOptions: AgentOptions
  signal: AbortSignal
  setup: ChildSetup
}

type StartFromData = (
  this: unknown,
  data: SessionData,
  options: DataStartOptions,
) => Promise<AgentHandle>

/**
 * DSH 0.4 起 `agents.create()` 只接受空会话，fork 历史必须走
 * `sessionData.create()` + `agents.createFromData()`；0.3 同样支持这条路径。
 * 旧版 `createFromData` 要求 `mode`，0.4 不接受 `restore` 以外的取值，传
 * `create` 两者皆可。
 */
async function startFromData(
  ctx: Context,
  data: SessionData,
  options: Omit<DataStartOptions, 'mode'>,
): Promise<AgentHandle> {
  const createFromData = ctx.agents.createFromData as unknown as StartFromData
  return createFromData.call(ctx.agents, data, { mode: 'create', ...options })
}

/**
 * DSH 0.4 的 `appendDelegatedPolicyOverrides` 多了一个 `childCtx` 参数；
 * 按函数形参个数选择调用形态，让同一份构建同时服务 0.3 与 0.4 宿主。
 */
function appendDelegatedPolicies(
  childCtx: Context,
  child: Agent,
  overrides: ReturnType<typeof captureDelegatedPolicyOverrides>,
): void {
  const fn = appendDelegatedPolicyOverrides as unknown as { length: number }
  if (fn.length >= 3) {
    const append = appendDelegatedPolicyOverrides as unknown as (
      ctx: Context,
      session: Agent['session'],
      overrides: ReturnType<typeof captureDelegatedPolicyOverrides>,
    ) => void
    append(childCtx, child.session, overrides)
  } else {
    const append = appendDelegatedPolicyOverrides as unknown as (
      session: Agent['session'],
      overrides: ReturnType<typeof captureDelegatedPolicyOverrides>,
    ) => void
    append(child.session, overrides)
  }
}

async function collectResult(child: Agent, stopReason: string): Promise<ChildResult> {
  await child.whenIdle()
  return { stopReason, output: finalAssistantOutput(child.session.ownEvents()) ?? [] }
}

function createRun(handle: AgentHandle, prompt: string, signal: AbortSignal, releaseGuard: (() => void) | undefined): ChildRun {
  const child = handle.agent
  let resolveDone!: (result: ChildResult) => void
  let rejectDone!: (error: unknown) => void
  const done = new Promise<ChildResult>((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })
  let settled = false
  let stopListening: (() => void) | undefined
  let disposing: Promise<void> | undefined

  const settle = (operation: () => void): void => {
    if (settled) return
    settled = true
    stopListening?.()
    stopListening = undefined
    signal.removeEventListener('abort', onAbort)
    operation()
  }

  const onAbort = (): void => {
    try {
      child.cancel({ kind: 'parent' })
    } catch {
      // The result is already failing; disposal still owns teardown.
    }
    settle(() => rejectDone(abortReason(signal)))
  }

  signal.addEventListener('abort', onAbort, { once: true })
  stopListening = child.ctx.on('session/event', (session, event) => {
    if (session !== child.session || event.type !== 'turn/end') return
    settle(() => {
      void collectResult(child, turnEndReason(event)).then(resolveDone, rejectDone)
    })
  })

  try {
    child.followup(createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: prompt }],
    }))
  } catch (error) {
    settle(() => rejectDone(error))
  }

  if (signal.aborted) onAbort()

  return {
    result: done,
    dispose: () => (disposing ??= (async () => {
      try {
        child.cancel({ kind: 'parent' })
      } catch {
        // Disposal is best-effort; the handle teardown below is authoritative.
      }
      try {
        await child.whenIdle()
      } catch {
        // Teardown still proceeds if the loop's idle wait fails.
      }
      try {
        await handle.dispose()
      } finally {
        releaseGuard?.()
        if (!settled) settle(() => rejectDone(new Error('side question disposed')))
      }
    })()),
  }
}

/**
 * 以完整父会话日志为 seed 建立一次性子 Agent，让宿主的 Agent Loop 负责
 * 组装 system prompt、运行时上下文、消息和工具定义。
 */
export async function startFullContextChild(input: FullContextChildInput): Promise<ChildRun> {
  const { ctx, parent, signal } = input
  const delegatedPolicies = captureDelegatedPolicyOverrides(parent)
  const childDepth = resolveChildDepth(parent, undefined)
  const agentOptions = resolveChildAgentOptions(
    parent,
    input.maxTokens === undefined ? undefined : { maxTokens: input.maxTokens },
    childDepth,
  )
  const events = parent.session.snapshotEvents()
  const seed = events.length === 0
    ? undefined
    : buildForkSeed(events, SessionSeq(events.length - 1))
  const inheritedEventCount = seed === undefined ? undefined : SessionLogOffset(events.length)
  const cwd = parent.session.header.cwd
  const releaseGuard = input.guard.ownId?.(input.childId)
  let feedbackInstalled = false

  let handle: AgentHandle
  try {
    const setup: ChildSetup = async (childCtx, child) => {
      await applyChildComposition(childCtx, parent, {})
      input.guard.own?.(child)
      childCtx.tools.guard(input.guard)
      feedbackInstalled = installFeedbackTool(childCtx, child, parent) !== undefined
      appendDelegatedPolicies(childCtx, child, delegatedPolicies)
      if (cwd !== undefined) {
        const workingDirectory = childCtx.get('workingDirectory') as {
          set(agent: Agent, path: string, signal?: AbortSignal): Promise<string>
        } | undefined
        if (workingDirectory !== undefined) await workingDirectory.set(child, cwd, signal)
      }
    }
    if (seed === undefined || inheritedEventCount === undefined) {
      handle = await ctx.agents.create({
        sessionId: input.childId,
        meta: childSessionMeta(parent, childDepth),
        agentOptions,
        signal,
        setup,
      })
    } else {
      const data = await ctx.sessionData.create(
        input.childId,
        { ...childSessionMeta(parent, childDepth), isSeeded: true },
        {
          seed,
          inheritedEventCount,
          parentSource: { sessionId: parent.id, endSeq: inheritedEventCount },
          signal,
        },
      )
      handle = await startFromData(ctx, data, { agentOptions, signal, setup })
    }
  } catch (error) {
    releaseGuard?.()
    throw error
  }

  const sections: string[] = []
  const history = formatSideHistory(input.history)
  if (history) sections.push(history)
  sections.push(input.prompt)
  if (feedbackInstalled && input.feedbackHint) sections.push(input.feedbackHint)
  sections.push(input.question)
  return createRun(handle, sections.join('\n\n'), signal, releaseGuard)
}
