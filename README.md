# 诗词摊煎饼

手机 Web 多人联机诗词游戏。线上地址：https://jianbing.lionhao.top

## 技术栈

- 前端：Vite + Preact + Canvas 2D（`client/`）
- 后端：Cloudflare Worker + Hono（`worker/index.ts`）
- 房间：每个房间一个 SQLite Durable Object（`worker/room-do.ts`），房间内容与权限的唯一真相
- 索引：D1（账号、会话、房间列表），迁移在 `migrations/`
- 规则：`shared/rules.ts`，前端预览与服务器裁决共用
- 诗词库：独立的 D1 库 `jianbing-poems`（迁移在 `migrations-poems/`），FTS5 逐字索引，供输入时的诗句提示（`worker/poems.ts`）

## 开发

```bash
npm install
npx wrangler d1 migrations apply jianbing --local   # 首次
npx wrangler d1 migrations apply jianbing-poems --local
node scripts/seed-poems.mjs --local                 # 导入诗词库（版本未变时自动跳过）
npm run dev                                         # http://localhost:5173
npm test                                            # 规则单测 + Worker/DO 集成测试
npm run typecheck
```

## 部署

`.env` 中需要 `CF_ACCOUNT_ID` 与 `CF_SECRET_ID`（Cloudflare API 令牌）：

```bash
npm run deploy   # 类型检查 → 测试 → 远程 D1 迁移 → 诗词库导入（有变化时）→ 构建 → wrangler deploy
```

`.dev.vars` 的存在是为了阻止 Wrangler 在本地开发时把 `.env` 中的令牌注入 Worker，请勿删除。

## 诗词库

基础版本，来自 [chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)（MIT）：唐诗三百首、千家诗、宋词三百首、诗经、楚辞、纳兰性德诗集、曹操诗集，约 1500 首、2.3 万句，繁体来源已转为简体。

- `node scripts/build-poems.mjs`：下载来源（固定提交）→ 繁转简 → 按标点切句、去重 → 生成 `data/poems.json`。要扩充词库，在脚本里增加来源即可，越靠前的来源在提示中越靠前。
- `node scripts/seed-poems.mjs --local|--remote [--force]`：按版本号整体重建 D1 诗词库。
- 修改排序规则后，把 `worker/poems.ts` 中的 `SUGGEST_REV` 加一，使边缘缓存失效。

## 数据安全

- 操作先写入 Durable Object 的 SQLite，再回复确认；`opId` 幂等去重，客户端未确认的操作存于 localStorage，重连后重发。
- 删除诗句为软删除；删除房间进入“最近删除”保留 30 天后才清除。
- Durable Object 自带 30 天时间点恢复（PITR），D1 自带 30 天 Time Travel。
- 尚未实现：定期导出到 R2 的长期备份。
