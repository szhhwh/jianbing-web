# 诗词摊煎饼

手机 Web 诗词游戏，支持多人联机和游客离线游玩。线上地址：https://jianbing.lionhao.top

## 联机房间与本地棋盘

登录后可在「联机房间」和「本地棋盘」之间切换。进入联机房间后，点顶部棋盘名称查看列表。房主可以创建棋盘、切换当前棋盘，房间成员会跟随切换。原有房间盘面保留为「棋盘 1」。

首次联网打开正式站点，浏览器会缓存游戏和诗词库。之后断网也能打开站点，点「本地棋盘」进入列表。可以创建多个棋盘，各自的进度只保存在当前浏览器。恢复联网或登录账号都不会上传本地数据。清除网站数据会删除本地棋盘和离线缓存。

联机和本地棋盘都可通过「更多 → 导出盘面」保存整张棋盘的图片，包含屏幕外已落子的诗句。标准和高清分别以每格 52 和 78 像素绘制，图片尺寸随棋盘范围扩大。图片标题默认使用棋盘名，可单独编辑。Logo、句数和日期可选，支持 PNG、JPEG 和浏览器可生成的 WebP。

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

本地注册和登录可使用 Cloudflare 的 [Turnstile 测试密钥](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)。将以下配置加入现有的 `.dev.vars`。

```dotenv
TURNSTILE_SITE_KEY=1x00000000000000000000AA
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
```

盘面导出端到端测试使用 `agent-browser` 和本地 Worker。配置上述测试密钥后，用独立目录初始化测试库并运行生产构建。

```bash
state=$(mktemp -d)
npx wrangler d1 migrations apply jianbing --local --persist-to "$state"
npx wrangler d1 migrations apply jianbing-poems --local --persist-to "$state"
npm run build
npx wrangler dev --local --config dist/jianbing/wrangler.json --port 4187 --persist-to "$state"
```

在另一终端运行 `npm run test:e2e:export`。测试会创建临时浏览器会话并把图片保存到输出中显示的临时目录。

## 部署

在 Cloudflare 创建一个允许 `jianbing.lionhao.top` 的 [Turnstile 小组件](https://developers.cloudflare.com/turnstile/get-started/widget-management/dashboard/)，地区选 Rest of World，模式选 Managed。在 `jianbing` Worker 的 Secrets 中配置 `TURNSTILE_SITE_KEY` 和 `TURNSTILE_SECRET_KEY`。如需在预览环境注册或登录，将对应的预览主机名也加入小组件的允许列表。

`.env` 中需要 `CF_ACCOUNT_ID` 与 `CF_SECRET_ID`（Cloudflare API 令牌）：

```bash
npm run deploy         # 类型检查 → 测试 → 主库迁移 → 构建 → 发布 Worker
npm run deploy:poems   # 诗词库迁移 → 全量重建线上诗词库
```

新环境首次发布前，先运行 `npm run deploy:poems` 初始化诗词库。

`.dev.vars` 的存在是为了阻止 Wrangler 在本地开发时把 `.env` 中的令牌注入 Worker，请勿删除。

## 诗词库

服务端全量库覆盖先秦至清，来自 [chinese-poetry](https://github.com/chinese-poetry/chinese-poetry) 和 [Werneror/Poetry](https://github.com/Werneror/Poetry)（均为 MIT），约 74.2 万首、628.4 万句唯一正文（作品中共 797.9 万句，含篇内叠句和跨作品复用）。繁体统一转为简体；含缺字/异体占位符、残句或无法完整切分的作品会被整首排除，避免截断和漏字。

两套语料的许可和版权声明随离线选集一起发布。[诗词数据许可](public/poems-license.txt)

- 已核对并应用上游开放 PR 的数据修正：chinese-poetry #419、#431、#378、#379、#384、#385，以及 Werneror/Poetry #11；依赖升级、格式化、脚本和非本库数据源的 PR 未纳入。
- `poem_lines` 只保存唯一的诗句正文，提示索引不会重复；`poem_line_links` 保存每首作品的完整顺序，篇内叠句和跨作品复用不会丢失。
- `data/poems-full.json.gz` 是服务端全量数据，由构建脚本生成，不进入 Git；`data/poems.json` 是约 2 千首、3 万句的游客离线选集。
- 修改来源后运行 `node scripts/build-poems.mjs`，重新生成两份数据。
- `node scripts/seed-poems.mjs --local` 更新本地诗词库（直接批量写入本地 D1 的 SQLite 文件），`npm run deploy:poems` 全量重建线上诗词库。全量重建会重新分配诗句 ID，数据更新后需递增 `SUGGEST_REV` 使旧缓存失效。
- 词库更新后，已有边缘缓存最多保留一天。
- 修改排序规则后，把 `worker/poems.ts` 中的 `SUGGEST_REV` 加一，使边缘缓存失效。

## 数据安全

- 操作先写入 Durable Object 的 SQLite，再回复确认；`opId` 幂等去重，客户端未确认的操作存于 localStorage，重连后重发。
- 删除诗句为软删除；删除房间进入“最近删除”保留 30 天后才清除。
- Durable Object 自带 30 天时间点恢复（PITR），D1 自带 30 天 Time Travel。
- 尚未实现：定期导出到 R2 的长期备份。
