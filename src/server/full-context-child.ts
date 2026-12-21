import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ContentBlock } from '@deepseek-ai/dsh-llm'
import {
  buildForkSeed,
  SessionId,
  SessionLogOffset,
  SessionSeq,
  type SessionEvent,
} from '@deepseek-ai/dsh-session'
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
    handle = await ctx.agents.create({
      sessionId: input.childId,
      meta: {
        ...childSessionMeta(parent, childDepth),
        ...(seed === undefined ? {} : { isSeeded: true }),
      },
      ...(seed === undefined || inheritedEventCount === undefined
        ? {}
        : {
          seed,
          inheritedEventCount,
          parentSource: { sessionId: parent.id, endSeq: inheritedEventCount },
        }),
      agentOptions,
      signal,
      setup: async (childCtx, child) => {
        await applyChildComposition(childCtx, parent, {})
        input.guard.own?.(child)
        childCtx.tools.guard(input.guard)
        feedbackInstalled = installFeedbackTool(childCtx, child, parent) !== undefined
        appendDelegatedPolicyOverrides(child.session, delegatedPolicies)
        if (cwd !== undefined) {
          const workingDirectory = childCtx.get('workingDirectory') as {
            set(agent: Agent, path: string, signal?: AbortSignal): Promise<string>
          } | undefined
          if (workingDirectory !== undefined) await workingDirectory.set(child, cwd, signal)
        }
      },
    })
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
