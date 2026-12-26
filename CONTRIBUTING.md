# Contributing

本地运行与配置见 [README.md](./README.md)。

## 代码组织

| 路径 | 职责 |
|------|------|
| `src/app/` | 路由、布局、metadata 和 HTTP 入口 |
| `src/modules/` | 业务功能；按需划分 `model`、`lib`、`server`、`ui` |
| `src/site/` | Header、Footer、主题与 SEO 等站点能力 |
| `src/shared/` | 通用 API、配置、UI 和多语言基础能力 |

依赖方向为 `app → modules/site/shared`、`site → modules/shared`、`modules → shared`。模块之间可复用公开能力，避免循环依赖。跨层引用使用 `@/`。

- 路由负责装配，业务逻辑放在对应模块；读取密钥的模块使用 `server-only`。
- 文件与目录使用 `kebab-case`，组件和类型使用 `PascalCase`，函数与变量使用 `camelCase`。
- `model/*-types.ts` 保存领域数据结构和枚举值；输入校验放在 `*-validation.ts`，权限判断放在 `auth-access.ts`，Context 类型由对应的 `*-state-context.ts` 维护。不要让共享数据类型依赖 React 组件。
- `model` 保存状态、Hook 和业务规则，`lib` 保存转换、请求和存储等实现，`server` 保存服务端实现，`ui` 保存组件与展示交互。`model`、`lib`、共享 Hook 不引用 `ui` 或 `server`。
- 名称说明用途：布尔状态使用 `is`、`has`、`can` 等前缀；时间常量写明 `MS` 或 `SECONDS`，像素阈值写明 `PX`。嵌套回调使用 `building`、`builder`、`player` 等明确名称；坐标 `x/y/z`、标准算法参数等保留惯用写法。
- 外部 API 的字段名在请求适配处保留，转入应用状态时使用 `camelCase`。解析 JSON 先使用 `unknown`，通过校验后读取字段；对象校验复用 `isRecord`，数组和空值不能当作数据对象。
- 跨功能的通用概念归入 `shared`，例如 `shared/i18n/localized-text.ts`；业务限制由对应模块的 `*-limits.ts` 维护，浏览器与服务端复用同一份值。聊天通知的 Service Worker 入口放在 `chat/worker`。
- 聊天连接和存储通过状态 Hook 衔接，UI 不直接创建连接或操作数据库。
- 登录状态由 `AuthProvider` 统一管理；`verified` 表示服务端已经确认身份，`isLoading` 也可能只是后台刷新。刷新时保留已验证的内容，退出、降权和切换账号时清理私有内容。导航可使用有期限的显示标记提前恢复入口，但该标记只保存时间戳，不恢复账号或授予权限。
- 删除功能时同步清理路由、样式、翻译和资源引用；注意 Next.js 约定文件也是入口。

## 多语言与资源

界面文案同时更新 `messages/zh-CN.json` 和 `messages/en.json`，翻译键归入对应业务命名空间。错误边界单独读取 `messages/page-error.json` 中的中英文案，避免向浏览器发送完整词库。新增、移动或删除键时同步修改调用方；动态外部键通过 `hasTranslationKey` 检查后使用。

站点品牌由 `src/shared/config/site-config.ts` 定义：正式站名使用 `SITE_NAME`，紧凑的导航标识使用 `SITE_SHORT_NAME`，运营团队使用 `ORGANIZATION_NAME`。品牌名不随语言变化。翻译需要品牌名时使用 `{siteName}` 或 `{organizationName}`，调用时传入 `SITE_TRANSLATION_VALUES`；不要在组件中另建按语言划分的文案表。

完整服务器介绍复用 `metadata.description`，简短定位复用 `nav.brand.subtitle`，分享卡的标题和短介绍使用 `metadata.social`。首页网页标题使用 `metadata.homeTitle`，其他页面复用栏目标题；标题通过 `src/site/seo/page-title.ts` 统一组合，首页为“站名 | 短定位”，内页为“页面名称 | 站名”，浏览器与链接分享使用同一结果。Wiki 正文中的首次介绍使用正式站名；插件和仓库名称按项目实际名称保留。

英文页面、栏目、导航入口与 Wiki 章节标题统一使用 Title Case，例如 `Ban Records`、`MCP Setup`、`PCL2 Homepage`、`Web Chat`。标题中间的短冠词、连词和介词（如 `a`、`the`、`and`、`of`、`to`）小写，首尾单词大写；连字符后的实词也大写，例如 `Non-Profit` 和 `In-Game`。缩写和专有名称保留 `MCP`、`PCL2`、`QQ`、`JSON`、`URL`、`WorldEdit` 等正确写法。说明、状态与操作提示使用句首式；玩家建筑名、公告和聊天内容保留作者原文。`check:i18n` 和 `check:wiki` 检查仓库维护的英文标题，标题格式工具只用于维护检查。

游戏连接地址使用 `MINECRAFT_SERVER_ADDRESS`，网页域名由 `SITE_URL` 派生。API 与聊天服务端点位于 `src/shared/config/service-config.ts`，连接代码和 CSP 引用同一配置。语言范围与语言名称由 `src/shared/i18n/routing.ts` 维护，Wiki 复用站点语言范围。建筑类型的显示名称复用 `buildings.types`。

品牌资源位于 `public/brand/`，页面图片位于 `public/images/`，公共路径集中在 `src/shared/config/site-config.ts`。修改 Logo 时同步更新派生图标，更新字体时保留许可证。

## Wiki 编辑

文章位于 `content/<locale>/<group>/*.mdx`。每个分组包含 `_group.mdx`，填写 `label` 和 `order`；文章元信息示例：

```yaml
---
title: 新手入门
description: 从加入社区到首次进入服务器的说明。
order: 10
icon: Home
---
```

- 元信息使用 YAML。分组只接受 `label`、`order` 和可选的 `access`，默认公开。文章只接受上例中的四个字段，省略 `order` 时按文件顺序以 10 递增，省略 `icon` 时使用 `Home`。含冒号加空格的文本要加引号，例如 `title: "Guide: Start"`。
- 中英文使用相同目录和文件名，分组、排序、图标与访问范围保持一致，同层级排序不重复。
- 正文从 `##` 开始，至少包含一个二级标题；不要重复一级标题。
- 管理分组保留 `access: staff`，仅在服务端验证管理身份后加载，不进入公开内容和搜索结果。
- MDX 仅使用仓库内经过评审的内容。正文支持 Markdown 和预先注册的 JSX 组件，属性使用字面值，不支持 JavaScript 表达式、导入或导出。组件用法参考[现有文档](./content/zh-CN/)。

## 验证

开发和生产构建都使用 Turbopack。Tailwind CSS 由 [next.config.ts](./next.config.ts) 中的 `@tailwindcss/turbopack` 加载，升级时与 `tailwindcss` 保持相同版本。

[资源准备脚本](./scripts/prepare-cap-assets.ts) 校验 Cap 所需的 WASM 版本并发布许可证。Turbopack 通过 [验证码加载器](./src/modules/join/lib/load-join-captcha.ts) 里的 `new URL(..., import.meta.url)` 打包同源资源。Cap 优先使用浏览器原生解压，缺少该能力时才按需加载 pako。升级时确认该脚本仍是 UMD 格式，可通过 `window.pako.inflateRaw` 调用。

用 `bun fmt <文件>` 格式化修改的代码，再运行下面的检查和测试：

```bash
bun check
bun run test
```

仅修改 Wiki 可运行 `bun check:wiki`，仅修改翻译可运行 `bun check:i18n`。路由、依赖或构建配置变更后补充 `bun run build`；界面变更检查实际页面和键盘操作。纯文档修改核对命令与链接即可。

测试优先覆盖权限、数据完整性与关键状态变化，避免重复验证类型检查已保证的内容或简单展示细节。

`bun run test`、`bun run test:chat` 和 `bun run test:compat` 默认使用 `--parallel`。Bun 按检测到的 CPU 核心数设置并行上限，按需启动进程，每个测试文件独立隔离。内存紧张时可用 `bun run test --parallel=4` 限制进程数。环境不支持多进程通信时，使用 `bun run test --parallel=1` 串行运行。

测试从 `bun:test` 导入 `vi`，使用 `vi.spyOn`、`vi.stubEnv` 和 `vi.stubGlobal` 模拟依赖。[bunfig.toml](./bunfig.toml) 会在每个测试开始前恢复这些修改。

需要 DOM 的测试在文件开头加 `// @vitest-environment happy-dom`，由 Bun 按文件加载。React 测试可从 [dom-test.ts](./tests/support/dom-test.ts) 导入 `test`，用 `await view.render(...)` 渲染，测试结束后自动卸载。需要保留 Bun 原生网络接口或为每次渲染单独创建窗口时，使用 [createBrowserEnvironment](./tests/support/browser-environment.ts) 并在结束时调用 `close()`。

## 提交

使用独立分支，一个 PR 聚焦一个问题。Commit 和 PR 标题采用 `<type>(<scope>): <summary>`，例如 `fix(auth): handle expired sessions`，其中 scope 可省略。

PR 描述使用[仓库模板](./.github/pull_request_template.md)，说明改动与验证结果；界面改动附必要截图。
