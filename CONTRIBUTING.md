# 贡献指南

创建独立分支，按 [README](./README.md#本地运行) 启动网站。每个 PR 聚焦一个问题。

## Wiki 编辑

在 [content/zh-CN/](./content/zh-CN/) 和 [content/en/](./content/en/) 同步编辑。两种语言的分组目录、文件名、排序、图标和访问权限保持一致。

- 参照[新手入门](./content/zh-CN/basics/getting-started.mdx)，在分组目录下创建 `.mdx` 文件。文件名去掉扩展名就是文章 ID。
- 在文件开头用 YAML 填写 `title` 和 `description`，可选填 `order` 和 `icon`。文章 ID 和排序值在同一语言的所有分组中各自唯一。
- 页面自动生成一级标题。正文至少写一个 `##` 小节，使用 Markdown 和[已注册的 MDX 组件](./src/modules/wiki/server/parse-wiki-article.ts)，组件属性用字面值。
- 新建分组时，添加 [`_group.mdx`](./content/zh-CN/basics/_group.mdx) 并填写 `label` 和 `order`。分组默认公开，管理手册使用 `access: staff`。

## 界面翻译

同步更新 [中文](./messages/zh-CN.json) 和 [英文](./messages/en.json) 词条，保持键名和插值参数一致。错误页文案单独维护在 [page-error.json](./messages/page-error.json)。

- 站名和团队名使用 `{siteName}` 和 `{organizationName}`，由 [SITE_TRANSLATION_VALUES](./src/shared/config/site-config.ts) 提供。
- 英文页面、导航和 Wiki 标题使用 Title Case，提示语用句首大写。专有名词沿用原拼写，玩家内容保留原文。

## 代码约定

[src/app/](./src/app/) 负责路由和页面组装，业务逻辑放在 [src/modules/](./src/modules/)。站点布局和 SEO 放在 [src/site/](./src/site/)，跨功能复用的代码放在 [src/shared/](./src/shared/)。样式按[样式指南](./src/app/styles/README.md) 组织。

- 文件和目录用 `kebab-case`，组件和类型用 `PascalCase`，函数和变量用 `camelCase`。跨层导入使用 `@/`。
- 模块内由 `ui` 和 `server` 调用 `model` 和 `lib`。外部数据在接入时校验。读取密钥的模块引入 `server-only`。
- 登录状态由 `AuthProvider` 管理。后台刷新时保留已验证的内容，退出、降权或切换账号时清除私有内容。
- 浏览器支持范围见 [.browserslistrc](./.browserslistrc)。通过特性检测选择原生 API 或兼容实现。

## 提交前检查

| 改动 | 验证方式 |
| --- | --- |
| Markdown 文档 | 核对命令、链接和示例 |
| Wiki | `bun check:wiki` |
| 界面翻译 | `bun check:i18n` |
| 代码 | 用 `bun fmt <文件>` 格式化，再运行 `bun check` 和 `bun run test` |
| 界面 | 检查桌面和移动端布局、键盘操作 |
| 路由、依赖或构建配置 | `bun run build` |
| [聊天 WASM](./src/modules/chat/wasm/) 的 Rust 源码或依赖 | 测试前运行 `bun run build:chat-wasm`，将更新后的 `chat-pqc.wasm` 一并提交 |

`bun check` 包含类型、Lint、翻译和 Wiki 检查。`bun run test` 按本机 CPU 核心数自动并行。用 `--parallel=4` 指定并行上限，用 `--parallel=1` 串行运行。

为权限、数据完整性和关键状态变化补充回归测试。React 交互测试可参考[移动端导航测试](./tests/compatibility/mobile-navigation.test.tsx)。

## 提交 PR

提交信息和 PR 标题使用 `<type>(<scope>): <summary>`，例如 `fix(auth): handle expired sessions`。`scope` 可省略。

按 [PR 模板](./.github/pull_request_template.md) 说明解决的问题、改动和验证结果。界面改动附截图，涉及其他仓库时附上配套 PR 链接。

提交贡献即表示你同意以 [AGPL-3.0-or-later](./LICENSE) 授权该贡献。
