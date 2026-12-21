# BTW side questions

Type `/btw <question>` in a session to ask a side question without interrupting the running task. Answers appear in their own bubbles and never enter the main conversation.

- **Full context**: each question runs through the host Agent Loop as a one-off child Agent, seeded from the parent's complete event log, including the open turn. It does not execute the main task or retry an in-flight tool call.
- **Side history**: later questions see the newest 20 earlier side-question exchanges. They are replayed at the tail of the request, separately from the main transcript, and stay in plugin-process memory until DSH restarts.
- **Bubble list**: `×` deletes the exchange from both the bubbles and later side questions. The square button only stops a running answer. Page reloads and other tabs hydrate from the server history.
- **Tools**: disabled by default; the plugin settings can allow a whitelist. When the user explicitly asks, the side question may use `send_message` once to deliver feedback to the main conversation. Main history is otherwise never rewritten.
- Install with `dsh plugin --profile web add @gooftoken/dsh-btw` and disable the upstream `@michengai/dsh-btw` first: both register `/btw`.
