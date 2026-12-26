# MikWeb

[Mik Casual](https://mcmik.top) 官网，使用 Next.js，支持中文与英文。提供 Wiki、建筑展示、网页聊天和社区加入入口。

## 本地运行

本地开发、构建、测试和启动服务使用 Bun 1.5.0，版本由 [package.json](./package.json) 的 `packageManager` 指定。Wiki 在服务端用 `Bun.YAML.parse` 读取文章元信息，请用 `bun start` 启动生产服务。

```bash
bun install
cp .env.example .env.local
bun dev
```

打开 <http://localhost:3000>。环境变量按需配置，字段说明见 [.env.example](./.env.example)。

| 功能 | 配置 |
|------|------|
| 登录、账号与投稿 | `MIKWEB_TO_MIKDATA_TOKEN` 用于服务端请求，在 Vercel 和 MikData 设置同名同值。`MIKDATA_AUTH_ORIGIN` 用于构建时的 CDN 重写和服务端请求，默认指向 `https://data.mcmik.top`。 |
| 建筑投稿图片上传 | 浏览器生成最长边 3840 像素以内的 WebP、渐进式 JXL 原图（合计最多 4 MiB），以及最长边 800 像素、最多 128 KiB 的 WebP 缩略图。MikWeb 将三个文件原样上传，MikData 校验后返回哈希和 JXL 封面的字节数。 |
| 建筑封面和详情 | 支持 JXL 增量解码的浏览器在列表只取前段，打开详情后从同一位置续传。其他浏览器先显示小 WebP，进入详情后加载原图。 |
| 网页聊天 | 浏览器通过 Cloudflare Tunnel 连接 `wss://chat.mcmik.top/ws`，用 `NEXT_PUBLIC_WEB_CHAT_PUBLIC_KEY` 固定 mikd 的 ML-DSA-87 签名公钥 |
| 加入社区 | `MATRIX_JOIN_URL` 与 QQ 群入口；QQ 入群码还需配置 Cap 和两组独立的 TOTP 密钥。加入后绑定游戏账号即可入服 |

网站通过 `GET /api/auth/me` 查询登录状态。CDN 为无会话 Cookie 的请求返回静态访客结果，其余请求转给 MikData。领票和握手授权使用 MikData 的 `POST /api/chat/connect`，mikd 直接向 MikData 续验登录。授权后，私聊端点登记、消息、公共与管理历史和回执共用浏览器到 mikd 的 WebSocket。支持 SharedWorker 的浏览器在同一登录的多个标签页之间共享连接。协议 `2026-12-05-1` 需要同步发布 mikd 和 MikWeb，沿用原有登录授权配置。[mikd 部署说明](https://github.com/Encinet/mik/blob/main/deploy/mikd/README.md)

加密私聊要求双方的网页聊天在线。浏览器取得聊天授权后自动登记临时签名公钥，由 mikd 将公钥绑定到当前登录。两个网页端点验签确认对方公钥，用一次性 ML-KEM-1024 双向建钥，并以独立的逐消息密钥保护正文。断开连接后密钥随连接清理。游戏可读投递需要逐条授权并绑定当前游戏会话，端到端加密投递在游戏内只显示提醒。私聊不进入服务端历史。[私聊协议](https://github.com/Encinet/mik/blob/main/docs/web-chat.md#端到端私聊协议)

聊天浏览器在领票前加载同源 WASM。RustCrypto 提供 ML-DSA-87 签名验签、ML-KEM-1024 和链状态，浏览器向 WASM 提供随机数。网站构建打包随源码分发的 WASM，修改 Rust 源码或依赖后用下表中的命令重建二进制。[WASM 源码及锁定依赖](./src/modules/chat/wasm/)

## 常用命令

| 命令 | 用途 |
|------|------|
| `bun dev` | 开发服务 |
| `bun run build` | 生产构建 |
| `bun run build:chat-wasm` | 使用固定的 Rust 工具链重建聊天 WASM |
| `bun start` | 运行生产服务 |
| `bun check` | 运行类型检查、Lint 错误检查、翻译和 Wiki 校验 |
| `bun lint` | 查看全部 Lint 错误和警告 |
| `bun fmt <文件>` | 格式化指定文件 |
| `bun run test` | 按本机 CPU 核心数自动并行运行回归测试，每个文件独立隔离 |

网站部署在 Vercel，Next.js 构建和非 Edge 函数使用 Bun。[vercel.json](./vercel.json) 按 [Vercel 支持的版本](https://vercel.com/docs/functions/runtimes/bun) 单独指定函数运行时为 `1.4.x`，升级时先在 Preview 验证。浏览器支持范围见 [.browserslistrc](./.browserslistrc)。

## 浏览器安全策略

页面使用每个请求独立的 CSP nonce，HTML 由服务器按请求渲染，不能跨请求缓存。Cache Components 继续缓存可复用的数据。若建筑目录切换图片存储，更新 `CSP_BUILDING_IMAGE_ORIGIN`。验证码 API 的来源取自 `CAP_API_ENDPOINT`，与服务器校验验证码共用端点配置。

生产构建对 Trusted Types 使用 Report-Only。浏览器开发者工具会显示违规记录。配置 `CSP_REPORT_ENDPOINT` 后，支持 Reporting API 的浏览器也会将报告发给该公开 HTTPS 端点。上线前在 Vercel Preview 检查实际 HTML 与 CSP 的 nonce 是否一致，并验证验证码、Vercel Analytics 和客户端导航。清理 Trusted Types 违规后再切换为强制策略。

主域的 HSTS 有效期为两年。启用 `includeSubDomains` 之前，需确认所有子域都能持续提供 HTTPS。

## MCP

端点为 `https://mcmik.top/api/mcp`，提供在线玩家、公告、建筑、封禁和公开 Wiki 查询。[HTTP 处理器](./src/modules/mcp/server/mcp-handler.ts) 使用官方 MCP SDK，同时支持 MCP 2026-07-28 和 2025 版无状态 Streamable HTTP 客户端。

公开工具的定义、参数校验和查询实现在 `src/modules/mcp/server/public-mcp-tools.ts`。`/api/mcp` 负责协议接入。等浏览器正式开放 WebMCP 后，可新增浏览器适配层并复用这份工具目录。

## 贡献

代码约定、Wiki 编辑与提交流程见 [CONTRIBUTING.md](./CONTRIBUTING.md)。
