import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-commands'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-data'
import type {} from '@deepseek-ai/dsh-tools'
import { CLOSE_COMMAND, HISTORY_COMMAND, HISTORY_ROUTE_PATH, JOB_ROUTE_PATH, MAX_QUESTION_LENGTH, parseCloseRequest, parseRequest, questionWithReference, QUERY_COMMAND, RUN_COMMAND } from './shared'
import { SIDE_MAX_OUTPUT_TOKENS } from './limits'
import { DEFAULT_TIMEOUT_MS, SideJobs } from './server/jobs'
import { createAnswerOnlyGuard, identityOfFromContext, parentNameOfFromContext } from './server/tool-guard'
import { startFullContextChild } from './server/full-context-child'
import { readSettings } from './server/settings'
import { translate } from './locales'
import { hideInternalCommands } from './server/command-visibility'

export const name = 'gooftoken-btw'
export const inject = ['commands', 'agents', 'tools', 'sessionData']
export { Config } from './server/settings'

/** 宿主命令只负责接入与身份绑定，不创建 HTTP 或持久侧聊接口。 */
export function apply(ctx: Context, config?: unknown): void {
  ctx.effect(() => hideInternalCommands(ctx.commands))
  // 配置每读一次都重新解包：设置面板改完立即对下一次旁问生效，不需要重载插件。
  const settingsNow = () => readSettings(config)
  const labels = new Set<string>(['gooftoken-btw'])
  const protection = createAnswerOnlyGuard(
    labels,
    identityOfFromContext(ctx),
    () => settingsNow().allowedTools,
    parentNameOfFromContext(ctx),
  )

  const jobs = new SideJobs(async request => {
    const t = translate(request.locale)
    const parentAgent = request.context as Agent | undefined
    if (parentAgent?.session?.header?.id === undefined) {
      throw new Error(t('error.provider'))
    }
    const settings = settingsNow()
    // 自定义提示词替换内置前缀；工具权限句始终追加，配置不能让模型误以为「什么都能调」。
    const permissions = settings.allowedTools.length === 0
      ? ''
      : `\n\n${t('agent.toolsAllowed', { tools: settings.allowedTools.join(', ') })}`
    const prefix = settings.promptPrefix === '' ? t('agent.promptPrefix') : settings.promptPrefix
    const parentMaxTokens = parentAgent.options?.maxTokens
    const maxTokens = typeof parentMaxTokens === 'number' && parentMaxTokens > 0
      ? Math.min(SIDE_MAX_OUTPUT_TOKENS, parentMaxTokens)
      : SIDE_MAX_OUTPUT_TOKENS
    return startFullContextChild({
      ctx,
      parent: parentAgent,
      childId: SessionId(globalThis.crypto.randomUUID()),
      prompt: `${prefix}${permissions}`,
      question: request.question,
      history: request.history,
      feedbackHint: t('agent.feedback', { target: parentAgent.session.header.id }),
      maxTokens,
      signal: request.signal,
      guard: protection,
    })
  }, DEFAULT_TIMEOUT_MS, {
    onError: error => ctx.logger.warn(error),
  })
  ctx.effect(() => () => jobs.dispose())

  ctx.effect(() => ctx.commands.register({
    name: 'btw',
    description: translate()('command.description'),
    input: { hint: translate()('command.hint') },
    recordInput: false,
    handler: invocation => {
      const question = invocation.rawInput.trim()
      if (!question) return { kind: 'error', text: translate()('error.empty') }
      if (question.length > MAX_QUESTION_LENGTH) return { kind: 'error', text: translate()('error.length') }
      const sessionId = invocation.agent.session.header.id
      const id = globalThis.crypto.randomUUID()
      const task = jobs.ask(sessionId, id, question, invocation.signal, invocation.agent)
      if (invocation.signal) {
        const onAbort = () => {
          void jobs.close(sessionId, id)
        }
        invocation.signal.addEventListener('abort', onAbort, { once: true })
        void task.finally(() => {
          invocation.signal?.removeEventListener('abort', onAbort)
        })
      }
      return task
    },
  }))
  ctx.effect(() => ctx.commands.register({
    name: RUN_COMMAND,
    description: translate()('command.internalRun'),
    recordInput: false,
    handler: invocation => {
      try {
        const request = parseRequest(invocation.rawInput)
        return jobs.ask(invocation.agent.session.header.id, request.id, questionWithReference(request.question, request.reference, request.locale), invocation.signal, invocation.agent, request.locale)
      } catch (error) { return { kind: 'error', text: error instanceof Error ? error.message : translate()('error.request') } }
    },
  }))
  ctx.effect(() => ctx.commands.register({
    name: CLOSE_COMMAND,
    description: translate()('command.internalClose'),
    recordInput: false,
    handler: invocation => {
      try {
        const request = parseCloseRequest(invocation.rawInput)
        if (!/^[a-zA-Z0-9-]{8,80}$/.test(request.id)) return { kind: 'error', text: translate()('error.id') }
        return jobs.close(invocation.agent.session.header.id, request.id, request.forget)
      } catch (error) {
        return { kind: 'error', text: error instanceof Error ? error.message : translate()('error.id') }
      }
    },
  }))
  ctx.effect(() => ctx.commands.register({
    name: QUERY_COMMAND,
    description: translate()('command.internalQuery'),
    recordInput: false,
    handler: invocation => {
      const id = invocation.rawInput.trim()
      if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) return { kind: 'error', text: translate()('error.id') }
      const status = jobs.query(invocation.agent.session.header.id, id)
      return { kind: 'success', text: JSON.stringify(status) }
    },
  }))
  ctx.effect(() => ctx.commands.register({
    name: HISTORY_COMMAND,
    description: translate()('command.internalHistory'),
    recordInput: false,
    handler: invocation => ({
      kind: 'success',
      text: JSON.stringify({ exchanges: jobs.historyOf(invocation.agent.session.header.id) }),
    }),
  }))

  const registerConnectionFetch = (connection: unknown, scope: Context) => {
    const conn = connection as { fetch?: { register: (route: unknown) => () => void } } | undefined
    if (conn?.fetch) {
      scope.effect(() => conn.fetch!.register({
        path: JOB_ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async (request: Request) => {
          const url = new URL(request.url)
          const session = url.searchParams.get('session')
          const id = url.searchParams.get('id')
          if (!session || !id) return new Response(JSON.stringify({ error: 'missing session or id' }), { status: 400, headers: { 'Content-Type': 'application/json' } })
          const status = jobs.query(session, id)
          return new Response(JSON.stringify(status), { status: 200, headers: { 'Content-Type': 'application/json' } })
        },
      }))
      scope.effect(() => conn.fetch!.register({
        path: HISTORY_ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async (request: Request) => {
          const session = new URL(request.url).searchParams.get('session')
          if (!session) return new Response(JSON.stringify({ error: 'missing session' }), { status: 400, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
          return new Response(JSON.stringify({ exchanges: jobs.historyOf(session) }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
        },
      }))
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], scope => registerConnectionFetch(scope.get('connection'), scope))
  } else {
    registerConnectionFetch(ctx.get('connection'), ctx)
  }
}
