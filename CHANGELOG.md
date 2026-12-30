## 0.1.7 (2026-12-30)

This was a version bump only for dsh-btw to align it with other projects, there were no code changes.

## 0.1.6 (2026-12-27)

This was a version bump only for dsh-btw to align it with other projects, there were no code changes.

## 0.1.5 (2026-12-24)

### 🩹 Fixes

- **dsh:** 放宽 schemastery 依赖以兼容 DSH 0.4 ([eb7628ea49](https://github.com/sparkjokerben/gooftoken/commit/eb7628ea49))

### ❤️ Thank You

- sparkjokerben

## 0.1.4 (2026-12-24)

### 🚀 Features

- **dsh:** 适配 DSH 0.4.0-alpha.1 并解除兼容上界 ([be37738f8d](https://github.com/sparkjokerben/gooftoken/commit/be37738f8d))

### 🩹 Fixes

- **dsh-btw:** 适配 DSH 0.4 的 fork 建子接口 ([ac73005380](https://github.com/sparkjokerben/gooftoken/commit/ac73005380))

### ❤️ Thank You

- sparkjokerben

## 0.1.3 (2026-12-24)

This was a version bump only for dsh-btw to align it with other projects, there were no code changes.

## 0.1.2 (2026-12-21)

This was a version bump only for dsh-btw to align it with other projects, there were no code changes.

## 0.1.1 (2026-12-21)

### 🚀 Features

- **dsh-btw:** 对齐插件发布工作流与分发元数据 ([6b0ee52879](https://github.com/sparkjokerben/gooftoken/commit/6b0ee52879))
- **dsh-btw:** 刷新后从服务端回填旁问历史 ([cd14d244c8](https://github.com/sparkjokerben/gooftoken/commit/cd14d244c8))
- **dsh-btw:** 删除旁问气泡时同步删除历史 ([9059922686](https://github.com/sparkjokerben/gooftoken/commit/9059922686))
- **dsh-btw:** 继承旁问历史并支持显式反馈 ([3575514025](https://github.com/sparkjokerben/gooftoken/commit/3575514025))
- **dsh-btw:** 用完整会话种子复用宿主 Agent Loop ([f0f275ef2e](https://github.com/sparkjokerben/gooftoken/commit/f0f275ef2e))

### 🩹 Fixes

- **dsh-btw:** 构建前清理 lib 旧产物 ([a058fcc5c9](https://github.com/sparkjokerben/gooftoken/commit/a058fcc5c9))

### ❤️ Thank You

- sparkjokerben

## [0.1.0] - 2026-12-21

### Features

- 旁问复用宿主 Agent Loop，继承包含当前未结束轮次在内的完整会话历史，不再截成约 4k 字符的参考文本。
- 每组主会话单独维护最近 20 组旁问历史，追加在请求末尾；删除气泡会同步删除模型历史，刷新页面和跨标签页从服务端回填。
- 允许在用户明确要求时通过同 schema 的 `send_message` 向主对话反馈一次，不改变工具定义与前缀缓存复用。
- 接入私有真源到公开仓同步、npm OIDC 发布及 DSH 插件详情元数据。
