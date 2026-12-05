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
node scripts/seed-poems.mjs --local                 # 迁移并增量更新本地诗词库
npm run dev                                         # http://localhost:5173
npm test                                            # 规则单测 + Worker/DO 集成测试
npm run typecheck
```

## 部署

`.env` 中需要 `CF_ACCOUNT_ID` 与 `CF_SECRET_ID`（Cloudflare API 令牌）：

```bash
npm run deploy         # 类型检查 → 测试 → 主库迁移 → 构建 → 发布 Worker
npm run deploy:poems   # 诗词库迁移 → 按差量更新线上诗词库
```

新环境首次发布前，先运行 `npm run deploy:poems` 初始化诗词库。

`.dev.vars` 的存在是为了阻止 Wrangler 在本地开发时把 `.env` 中的令牌注入 Worker，请勿删除。

## 诗词库

基础版本，来自 [chinese-poetry](https://github.com/chinese-poetry/chinese-poetry)（MIT）：唐诗三百首、千家诗、宋词三百首、诗经、楚辞、纳兰性德诗集、曹操诗集，约 1500 首、2.3 万句，繁体来源已转为简体。

- 修改来源后运行 `node scripts/build-poems.mjs`，生成新的 `data/poems.json`。
- `node scripts/seed-poems.mjs --local` 更新本地诗词库，`npm run deploy:poems` 更新线上诗词库。更新时保留已有诗句的 ID，新诗句按导入顺序排在同档候选的末尾。已移除的诗句会从诗词库和全文索引一起删除。
- 词库更新后，已有边缘缓存最多保留一天。
- 修改排序规则后，把 `worker/poems.ts` 中的 `SUGGEST_REV` 加一，使边缘缓存失效。

## 数据安全

- 操作先写入 Durable Object 的 SQLite，再回复确认；`opId` 幂等去重，客户端未确认的操作存于 localStorage，重连后重发。
- 删除诗句为软删除；删除房间进入“最近删除”保留 30 天后才清除。
- Durable Object 自带 30 天时间点恢复（PITR），D1 自带 30 天 Time Travel。
- 尚未实现：定期导出到 R2 的长期备份。
