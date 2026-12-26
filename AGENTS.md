# MikWeb 开发指南

使用 [package.json](./package.json) 中 `packageManager` 指定的 Bun 版本。

## 文档维护

代码任务默认保持文档原样。仅在用户明确要求、读者需要调整操作步骤或本次改动使原文失准时，就地修订相关段落。

- [README](./README.md) 介绍项目用途、运行、配置和部署。
- [贡献指南](./CONTRIBUTING.md) 说明代码组织、双语内容规范、验证和提交流程。
- `AGENTS.md` 记录跨任务复用的代理工作约定。

每项说明只维护一处，其他位置用链接引用。升级记录、实现细节、排查过程和测试结果写在提交说明、PR 或交付回复中。

## 按任务选用技能

- 修改 HTML、CSS、React 界面或客户端逻辑前，先用 [`$modern-web-guidance`](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/SKILL.md) 逐项搜索相关 Web API 或交互模式，读取匹配的指南。样式组织见[样式指南](./src/app/styles/README.md)。
- 修改或审查[聊天 WASM](./src/modules/chat/wasm/) 的 Rust 源码或 Cargo 配置时，用 [`$rust-skills`](https://github.com/leonardomso/rust-skills/blob/master/SKILL.md) 查阅相关规则。修改源码或依赖后，运行 `bun run build:chat-wasm` 重建二进制，再运行 `bun run test:chat`。

以各技能上游默认分支的最新提交为准。可直接阅读上方的 `SKILL.md`，或运行对应命令临时获取技能及配套文件。相对路径从命令输出末尾的目录解析。

```sh
bun x --bun skills@1.12.2 use GoogleChrome/modern-web-guidance --skill modern-web-guidance
bun x --bun skills@1.12.2 use leonardomso/rust-skills --skill rust-skills
```

## 实现与验证

- 升级依赖时，核对新版 API 和弃用说明，同步更新调用方、测试和锁文件。原生能力覆盖现有行为后，移除对应的封装和依赖。
- 以 [.browserslistrc](./.browserslistrc) 的 `production` 为兼容范围。对仅部分目标浏览器支持的 API，使用特性检测并分别验证原生实现和兼容实现。
- 修改聊天存储时用 `bun run test:chat` 验证[旧数据迁移](./tests/chat/history-upgrade.test.ts)。修改 MCP 接口时用 `bun run test:compat` 验证[客户端兼容性](./tests/compatibility/mcp.test.ts)。
- 按[改动类型](./CONTRIBUTING.md#提交前检查) 运行检查。界面改动在浏览器中验证桌面和移动端布局、键盘操作与焦点变化。
- 文档和界面文案直接说明操作与结果，示例优先链接仓库中的实际用法。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
