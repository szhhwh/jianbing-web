# 诗词摊煎饼

> 一句接一句，越摊越大。

面向手机 Web 与桌面浏览器的中文诗词接龙游戏，支持**多人实时联机**、**单人离线游玩**与**整盘高清导出**。

线上体验：[https://jianbing.lionhao.top](https://jianbing.lionhao.top)

---

## 产品亮点

- **四向交叠，真正「摊煎饼」**：支持横排（左→右 / 右→左）与竖排（上→下 / 下→上），相同汉字可共用一格，既能横竖交叉，也能同时与多句诗在多处交叠。
- **点亮灯泡，海量诗词联想**：写诗时点击输入框旁的灯泡图标，可根据已输入的字实时检索诗词名句并一键填入：
  - **联机模式**：覆盖先秦至清约 **74.2 万首**作品、**628.4 万句**唯一诗句（繁体统一转简体）。
  - **离线 / 单人模式**：内置约 **2 千首、3 万句**精选离线诗词库，断网也能正常联想。
- **零门槛单人 & PWA 离线可用**：无需登录即可进入「单人游玩」；首次联网访问后浏览器会自动缓存游戏与离线诗词库，支持添加到手机主屏幕，断网也能打开继续创作。
- **多人实时协作，一房多盘**：通过邀请链接即可拉好友进房一起摊；不同玩家的诗句以不同色调区分，支持多诗盘切换、操作撤销/重做，以及断线重连自动续传。
- **整张诗盘高清导出**：通过「更多 → 导出盘面」可将屏幕内外的全部诗句渲染为完整图片，支持自定义标题、Logo / 句数 / 日期开关、**PNG / JPEG / WebP** 格式，以及**标准 / 高清 / 超清**三档清晰度，所见即所得。
- **轻量账号与安全保障**：无需手机号或邮箱，注册即生成恢复码用于找回密码；删除的房间会在「最近删除」保留 **30 天**，期间可随时恢复。

---

## 怎么玩

1. **写一句诗**：点击底部「写一句诗」，输入 2–20 个汉字（自动忽略标点与空格），点击「生成活字」后拖动到盘面上即可落子。
2. **切换方向**：再次点击方向栏的「横」或「竖」按钮，可切换为从右到左或从下到上排列。
3. **操作与接字**：轻点盘面上已有的诗句，可以**移动、改横/竖排、改字、删除**，或点**「接字」**以选中汉字接续新诗句（句中有重复字时可点「换一个」切换对齐字）。
4. **浏览盘面**：单指拖动平移，双指缩放视图，也可点击「全览」一键查看整张诗盘。
5. **放置规则**：交叉格必须是相同的字；不能与已有诗句完全重合，也不能整句被另一句包含。

---

## 联机房间与本地诗盘

- **诗盘大小** 创建房间的首盘、新建房间诗盘或本地诗盘时，可选无限大小或固定大小。固定盘的宽、高可分别设置为 1–500 格，整句都要放在边框内。创建后无法更改大小，已有诗盘沿用无限模式。
- **查看其他诗盘** 成员点击房间标题，在列表中选择其他诗盘即可只读查看。点击「返回当前诗盘」继续游玩。房主切换当前诗盘或删除正在查看的诗盘时，成员会自动回到大家一起玩的诗盘。
- **联机房间**：登录后可创建房间或通过邀请链接加入他人房间。房主可以创建并切换房间内的多个诗盘（成员会跟随同步切换）、锁定房间（仅房主可落子与修改）、控制是否允许成员修改他人诗句、移出成员或重置邀请链接。
- **本地诗盘**：在首页切换到「本地诗盘」即可免登录游玩，支持新建和管理多个诗盘。本地诗盘的进度仅保存在当前浏览器中，恢复联网或登录账号不会自动上传；清除浏览器网站数据会一并删除本地诗盘与离线缓存。

---

## 技术栈

- **前端**：Vite + Preact + Canvas 2D（`client/`），内置 Service Worker 离线缓存（`client/sw.js`）
- **后端**：Cloudflare Workers + Hono（`worker/index.ts`）
- **房间同步**：每个房间对应一个 SQLite Durable Object（`worker/room-do.ts`），作为房间状态与权限的唯一真相
- **主数据库**：Cloudflare D1（账号、会话、房间索引，迁移位于 `migrations/`）
- **诗词库**：独立 D1 库 `jianbing-poems`（迁移位于 `migrations-poems/`），基于 FTS5 逐字索引提供输入提示（`worker/poems.ts`）
- **共用规则与协议**：`shared/rules.ts` 供前端预览与服务端裁决共用；`shared/protocol.ts` 定义实时消息与校验 schema

---

## 本地开发与测试

```bash
npm install
npx wrangler d1 migrations apply jianbing --local   # 首次初始化主库
node scripts/build-poems.mjs                        # 生成全量与离线诗词数据（首次或更新词库时）
node scripts/seed-poems.mjs --local                 # 迁移并增量更新本地诗词库
npm run dev                                         # 启动开发服务器 http://localhost:5173
```

常用校验命令：

```bash
npm run typecheck   # 前端与 Worker 类型检查
npm test            # 规则单测 + Worker/DO 集成测试
npm run build       # 生产构建
```

### 本地 Turnstile 测试配置

本地注册和登录可使用 Cloudflare 的 [Turnstile 测试密钥](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)，将以下内容添加到 `.dev.vars`：

```dotenv
TURNSTILE_SITE_KEY=1x00000000000000000000AA
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
```

> `.dev.vars` 同时用于阻止 Wrangler 在本地开发时将 `.env` 中的部署令牌注入 Worker，请勿删除。

### 盘面导出 E2E 测试

配置上述测试密钥后，用独立目录初始化测试库并启动本地 Worker：

```bash
state=$(mktemp -d)
npx wrangler d1 migrations apply jianbing --local --persist-to "$state"
npx wrangler d1 migrations apply jianbing-poems --local --persist-to "$state"
npm run build
npx wrangler dev --local --config dist/jianbing/wrangler.json --port 4187 --persist-to "$state"
```

在另一终端运行 `npm run test:e2e:export`，脚本会创建临时浏览器会话并将导出图片保存到输出提示的临时目录中。

---

## 部署

1. 在 Cloudflare 创建允许线上域名的 [Turnstile 小组件](https://developers.cloudflare.com/turnstile/get-started/widget-management/dashboard/)（地区选 Rest of World，模式选 Managed），并在 Worker Secrets 中配置 `TURNSTILE_SITE_KEY` 与 `TURNSTILE_SECRET_KEY`。
2. 在 `.env` 中配置 `CF_ACCOUNT_ID` 与 `CF_SECRET_ID`（Cloudflare API 令牌）。
3. 执行部署命令：

```bash
npm run deploy:poems   # 诗词库迁移 → 全量重建线上诗词库（新环境首次发布前先执行）
npm run deploy         # 类型检查 → 测试 → 主库迁移 → 构建 → 发布 Worker
```

---

## 诗词数据与许可

- 数据来源：[chinese-poetry](https://github.com/chinese-poetry/chinese-poetry) 与 [Werneror/Poetry](https://github.com/Werneror/Poetry)（均为 MIT 协议），许可与版权声明随离线选集一同发布于 [public/poems-license.txt](public/poems-license.txt)。
- 构建脚本会统一简繁转换，并整首排除含缺字/异体占位符、残句或无法完整切分的作品；同时纳入了经核对的上游修正 PR（`chinese-poetry` #419、#431、#378、#379、#384、#385 及 `Werneror/Poetry` #11）。
- `poem_lines` 保存唯一诗句正文，`poem_line_links` 保存每首作品的完整顺序，兼顾提示去重与篇章完整性。
- `data/poems-full.json.gz` 为服务端全量数据（不进入 Git）；`data/poems.json` 为游客离线选集。
- 修改诗词数据或排序规则后，需递增 `worker/poems.ts` 中的 `SUGGEST_REV` 以使边缘缓存失效（已有边缘缓存最多保留一天）。

---

## 数据安全

- 联机操作先写入 Durable Object 的 SQLite 再回复确认；客户端未确认的操作暂存于 `localStorage`，重连后以原 `opId` 重发，服务端幂等去重。
- 删除诗句为软删除；删除房间会进入「最近删除」保留 30 天后再彻底清除。
- 依托 Cloudflare Durable Object 30 天时间点恢复（PITR）与 D1 30 天 Time Travel 保障底层数据可追溯。
