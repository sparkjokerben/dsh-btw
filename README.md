# DSH BTW (derived build)

> `@gooftoken/dsh-btw`, derived from [MichengAI/dsh-btw](https://github.com/MichengAI/dsh-btw) v1.4.10 under Apache-2.0; upstream copyright remains with MichengAI. Supports DeepSeek Harness `>=0.3.0-rc.2 <0.4.0-0` only.

Type `/btw <question>` in a DSH session to ask a side question without interrupting the running task. Answers stay in their own bubble and are not written back to the main conversation.

## Install

```bash
dsh plugin --profile web add @gooftoken/dsh-btw
```

Disable the upstream `@michengai/dsh-btw` first: both register `/btw`.

## Differences from upstream

- The side question creates a one-off child Agent with `ctx.agents.create()`, seeded from the parent's complete event log, **including the currently open turn**.
- The request is assembled by the host Agent Loop: system prompt, runtime context, tool definitions, and messages all go through the host's own `preStep` / `assemble` / `buildRequest` path.
- The open turn is no longer compressed into a roughly 4k-character reference block, so a long turn keeps its recent execution progress instead of only its beginning.
- A tool call still running in the parent is closed by the host's `buildForkSeed()` with the `forked` synthetic result, so the child knows the parent may have completed it after the fork point and does not retry blindly.
- Each main session keeps its newest 20 side-question exchanges in memory (cleared when DSH restarts). A later side question replays them at the **end** of the request, after the current parent history, so earlier side questions stay visible without being inserted back into the main transcript and shortening its prefix.
- Closing a completed bubble with `×` removes that exchange from both the bubble list and the history; the stop button on a running question only cancels it and records nothing. Capacity eviction deletes the oldest exchange the same way, so the visible list stays identical to what later side questions see.
- The client treats the server history as the source of truth: it hydrates bubbles on mount, polls the history route, and refreshes on focus/visibility. A page reload, another tab, or a server-side history reset therefore updates the bubble list to match what later side questions will actually see.
- All tools are rejected by default; a whitelist can be configured in the plugin settings. The inherited `send_message` tool is shadowed by a same-schema definition that only relays a message to the main conversation, and only when the user explicitly asks for that. One feedback per side question; the main conversation receives it as a user message at its next step or turn. The tool schema stays byte-identical to the parent, preserving prompt-cache reuse.

## Features

- Complete completed-turn and in-flight-turn context
- Newest 20 earlier side-question exchanges replayed at the request tail
- Explicit, user-requested feedback from a side question to the main conversation
- Independent answer bubble with Markdown, copy, collapse, expand, and close
- Follows DSH themes and all eight built-in locales
- Cancellable while answering
- Execution-time tool whitelist (text answers plus explicit feedback by default)

## Development

```bash
pnpm --filter @gooftoken/dsh-btw run typecheck
pnpm --filter @gooftoken/dsh-btw run test
pnpm --filter @gooftoken/dsh-btw run build
```

Build output goes to `lib/`.

## License

[Apache-2.0](LICENSE). The complete upstream history and copyright notices are retained in this repository.
