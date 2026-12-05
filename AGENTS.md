# AGENTS.md

## 项目概况

诗词摊煎饼是面向手机 Web 的多人联机诗词游戏。前端使用 Vite、Preact 和 Canvas 2D，后端使用 Cloudflare Workers、Hono、Durable Objects 和 D1。具体行为以当前代码和测试为准，`docs/implementation-plan.md` 可用于了解早期设计。

## 代码入口

- `client/pages/` 管理页面，`client/board/Board.ts` 处理盘面绘制和手势，`client/room/store.ts` 管理联机状态和待确认操作。
- `worker/index.ts` 处理 HTTP API、账号会话和 WebSocket 接入。每个房间由一个 `worker/room-do.ts` 中的 SQLite Durable Object 管理，房间内容和权限以它为准。主 D1 库保存账号、会话和房间索引，迁移位于 `migrations/`。
- `shared/rules.ts` 供前端预览和服务端裁决共用。`shared/protocol.ts` 定义实时消息类型和客户端消息的校验 schema。
- `worker/poems.ts` 提供诗句提示，使用独立的 `jianbing-poems` D1 库。服务端全量诗词数据在 `data/poems-full.json.gz`，游客离线选集在 `data/poems.json`，迁移位于 `migrations-poems/`。`poem_lines` 保存唯一诗句正文，`poem_line_links` 保存每首作品的完整顺序。

## 本地开发

先运行 `npm ci`。首次建立本地数据库时执行以下命令，之后用 `npm run dev` 启动开发服务。

```sh
npx wrangler d1 migrations apply jianbing --local
node scripts/build-poems.mjs
node scripts/seed-poems.mjs --local
```

- `npm run typecheck` 检查前端和 Worker 类型，`npm test` 运行规则、API、联机和诗句提示测试。测试环境会自行应用两套 D1 迁移。
- `npm run build` 验证前端和 Worker 的生产构建。修改盘面或联机交互时，按改动范围验证手机触控、软键盘和双客户端同步。

## 修改约定

- 修改排布规则时复用 `shared/rules.ts` 的坐标和放置校验。四种方向都以首字为锚点，汉字长度按 Unicode 码点计算。
- 修改实时协议时同步检查 schema、`RoomDO` 和 `RoomStore`。服务端先持久化操作再确认，客户端断线重连后用原 `opId` 重发未确认的操作，服务端据此去重。
- 修改诗句提示排序后递增 `worker/poems.ts` 的 `SUGGEST_REV`，使旧的边缘缓存失效。需要更新诗词数据时，用 `node scripts/build-poems.mjs` 重新生成 `data/poems-full.json.gz` 和游客离线选集 `data/poems.json`。
- 诗词库用 `poem_lines` 保存唯一诗句正文，用 `poem_line_links` 保存每首作品的完整顺序；修改导入逻辑时保持两者一致。
- 保留本地 `.dev.vars`，它用于阻止 Wrangler 将 `.env` 中的凭据注入本地 Worker。凭据、构建产物和本地数据库文件均留在 Git 之外。
- `npm run deploy` 执行远程主库迁移并发布 Worker。`npm run deploy:poems` 单独迁移并全量重建远程诗词库。仅在用户要求对应部署时执行。
