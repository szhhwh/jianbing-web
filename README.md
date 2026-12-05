# 诗词摊煎饼

手机 Web 多人联机诗词游戏。线上地址：https://jianbing.lionhao.top

## 技术栈

- 前端：Vite + Preact + Canvas 2D（`client/`）
- 后端：Cloudflare Worker + Hono（`worker/index.ts`）
- 房间：每个房间一个 SQLite Durable Object（`worker/room-do.ts`），房间内容与权限的唯一真相
- 索引：D1（账号、会话、房间列表），迁移在 `migrations/`
- 规则：`shared/rules.ts`，前端预览与服务器裁决共用

## 开发

```bash
npm install
npx wrangler d1 migrations apply jianbing --local   # 首次
npm run dev                                         # http://localhost:5173
npm test                                            # 规则单测 + Worker/DO 集成测试
npm run typecheck
```

## 部署

`.env` 中需要 `CF_ACCOUNT_ID` 与 `CF_SECRET_ID`（Cloudflare API 令牌）：

```bash
npm run deploy   # 类型检查 → 测试 → 远程 D1 迁移 → 构建 → wrangler deploy
```

`.dev.vars` 的存在是为了阻止 Wrangler 在本地开发时把 `.env` 中的令牌注入 Worker，请勿删除。

## 数据安全

- 操作先写入 Durable Object 的 SQLite，再回复确认；`opId` 幂等去重，客户端未确认的操作存于 localStorage，重连后重发。
- 删除诗句为软删除；删除房间进入“最近删除”保留 30 天后才清除。
- Durable Object 自带 30 天时间点恢复（PITR），D1 自带 30 天 Time Travel。
- 尚未实现：定期导出到 R2 的长期备份。
