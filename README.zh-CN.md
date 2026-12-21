# DSH BTW（自有衍生版）

> `@gooftoken/dsh-btw`，衍生自 [MichengAI/dsh-btw](https://github.com/MichengAI/dsh-btw) v1.4.10，按 Apache-2.0 发布；上游版权归 MichengAI。仅支持 DeepSeek Harness `>=0.3.0-rc.2 <0.4.0-0`。

在 DSH 会话中输入 `/btw 问题`，即可发起一次独立旁问。旁问不写入主会话，也不打断正在执行的主任务。

## 安装

```bash
dsh plugin --profile web add @gooftoken/dsh-btw
```

安装前先停用上游 `@michengai/dsh-btw`，两者都会注册 `/btw`。

## 与上游实现的区别

- 旁问通过 `ctx.agents.create()` 建立一次性子 Agent，以父会话的完整事件日志作为 fork seed，**包含当前尚未结束的 turn**。
- 请求由宿主 Agent Loop 正常组装：system prompt、运行时上下文、工具定义和 messages 都走宿主自己的 `preStep` / `assemble` / `buildRequest` 链路。
- 不再把进行中轮次压缩成约 4k 字符的参考文本，因此长 turn 不会只保留开头、丢掉最近的执行进展。
- 父会话中尚未返回结果的工具调用由宿主 `buildForkSeed()` 按 `forked` 语义补齐合成收尾；子 Agent 会看到「父会话可能在 fork 点之后完成了该工具」，不会盲目重试。
- 每个主会话在插件进程内单独保留最近 20 组旁问问答（重启 DSH 后清空）。后续旁问会把它们追加在**请求末尾**、当前父会话历史之后；旧旁问不会被插回主历史，因此不会缩短主会话的前缀。
- 已完成气泡上的 `×` 会同时删除该组历史和气泡；运行中的停止按钮只取消任务，不留下历史。容量淘汰也删除最旧一组，保证界面列表与后续旁问看到的历史一致。
- 客户端以服务端历史为唯一真源：挂载时回填气泡、定时读取历史路由，并在窗口重新聚焦/可见时刷新。刷新页面、切换标签页或服务端历史被清空后，气泡列表都会同步到后续旁问实际会看到的内容。
- 默认拒绝所有工具；可在插件设置里配置工具白名单。继承来的 `send_message` 会被同 schema 的旁问版本遮蔽，只负责把用户明确要求转达的内容送进主会话；每次旁问最多反馈一次，主会话会在下一个 step 或 turn 以用户消息收到。工具 schema 与主会话保持一致，避免破坏前缀缓存。

## 功能

- 已完成轮次和进行中轮次的完整上下文
- 最近 20 组旁问问答，追加在请求末尾重放
- 用户明确要求时，从旁问向主会话发送反馈
- 独立答案气泡，支持 Markdown、复制、折叠、展开、关闭
- 跟随 DSH 主题，支持官方 8 门内置语言
- 随时停止正在回答的旁问
- 工具执行期白名单（默认文字回答，加用户明确要求的反馈）

## 开发

```bash
pnpm --filter @gooftoken/dsh-btw run typecheck
pnpm --filter @gooftoken/dsh-btw run test
pnpm --filter @gooftoken/dsh-btw run build
```

构建产物在 `lib/`。包入口、`dsh` bundle patch 和设置卡片位于本目录。

## 许可

[Apache-2.0](LICENSE)。完整上游历史和版权声明保留在仓库中。
