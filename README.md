# MikWeb

MikWeb 是 [Mik Casual](https://mcmik.top) Minecraft 服务器的中英文官网，使用 Next.js 和 TypeScript 构建。

## 本地运行

在仓库根目录使用 [Bun 1.5.0](./package.json) 启动开发服务。

```bash
bun install --frozen-lockfile
bun dev
```

打开 <http://localhost:3000> 即可预览公开页面和 Wiki。

## 功能配置

调试以下功能时，将 [.env.example](./.env.example) 复制为 `.env.local`，填写对应字段后重启开发服务。

| 功能 | 配置 |
| --- | --- |
| 登录、账号与建筑投稿 | 将 `MIKDATA_AUTH_ORIGIN` 指向 MikData 的 HTTPS 地址，在两端设置相同的 `MIKWEB_TO_MIKDATA_TOKEN`。 |
| 网页聊天 | 先配置登录，再将 [mikd](https://github.com/Encinet/mik/blob/main/deploy/mikd/README.md) 启动时输出的公钥填入 `NEXT_PUBLIC_WEB_CHAT_PUBLIC_KEY`。 |
| 加入社区 | 填写 Matrix 和 QQ 群链接。要启用 QQ 入群码，配置 Cap 验证并为每个群设置独立的 TOTP 密钥。 |

## 构建与部署

先用 `bun run build` 构建，再用 `bun start` 启动生产服务。Vercel 的构建命令和函数运行时见 [vercel.json](./vercel.json)。

页面按请求生成 CSP nonce。配置反向代理时，保留 HTML 响应的 `Cache-Control: private, no-store`。

## 许可证

© 2026 Encinet. MikWeb 采用 [AGPL-3.0-or-later](./LICENSE) 许可。
