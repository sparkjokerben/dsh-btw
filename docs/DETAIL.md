# BTW side questions

Type `/btw <question>` in a session to ask a side question without interrupting the running task. Answers appear in their own bubbles and never enter the main conversation.

- **Upstream baseline**: based on MichengAI/dsh-btw v1.5.1. Full context, managed subagent lifecycle, legacy-host fallbacks, short-term memory budgets, preview-confirmed replies and tool allowlists come from upstream.
- **Bubble restore & sync**: completed bubbles are restored from server short-term memory after refresh; other tabs on the same session sync additions and deletions every 5 seconds and on focus/visibility. Closing a history-backed bubble also removes its memory entry so later side questions no longer see it. Answering, close-failed and pending-reply bubbles stay local.
- **Clear memory**: releases only model short-term memory and leaves already-open bubbles visible in current or other tabs, but cleared bubbles are not restored after refresh. Restart, expiry or eviction also ends restoration.
- **Display limits**: restored text follows the short-term memory limits and may carry a truncation ellipsis; the original quoted selection stays only in the bubble that opened with the question. Without the history route only the memory bar remains; answers are not restored.
- Install with `dsh plugin --profile web add @gooftoken/dsh-btw` and disable the upstream `@michengai/dsh-btw` first: both register `/btw`.
