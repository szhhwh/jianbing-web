# 《诗词摊煎饼》联机版实现计划

> 目标：手机 Web 多人联机摊煎饼游戏，部署在 Cloudflare，房间永久保存、存档不丢。
> 本计划已吸收前一轮设计评审的修正（同向禁止共格、待定态放置、取消双击全览、服务器裁决等）。

---

## 0. 总体架构

```
手机浏览器 (Vite + Preact + Canvas2D)
   │  HTTPS: 登录 / 房间列表 / 建房 / 删房
   │  WebSocket: 房间内实时操作
   ▼
Cloudflare Worker (Hono 路由 + 静态资源)
   ├── D1  : 账号、会话、房间元数据、成员索引（"我创建的/我加入的"）
   ├── RoomDO (每房间一个 SQLite Durable Object)
   │         : 诗句、操作日志、房间成员与权限 —— 房间内容的唯一真相
   ├── R2  : 每日房间快照 + D1 导出（长期异地备份）
   └── Cron: 每日备份任务、过期删除房间的清理
```

关键原则：

1. **服务器裁决**：所有放置/移动/旋转/删除/撤销都由 RoomDO 串行校验后写入，客户端只做预览。
2. **规则代码共享**：冲突检测写在 `shared/rules.ts`，前后端用同一份代码，前端预览与服务器判定永远一致。
3. **先落盘再确认**：RoomDO 写入 SQLite 后才回 ack，DO 的 output gate 保证"客户端收到确认 ⇒ 数据已持久化"。
4. **句子为唯一真相，网格为派生**：持久化只存诗句，网格在内存中由诗句重建，杜绝两份数据不一致。

---

## 1. 技术选型

| 层 | 选型 | 理由 |
|---|---|---|
| 构建 | Vite + `@cloudflare/vite-plugin` + Wrangler 4 | 前后端一个仓库、一次部署（Workers Static Assets） |
| 前端 UI | Preact + TypeScript | 体积小，适合手机首屏 |
| 盘面渲染 | 原生 Canvas 2D，自写相机/手势 | 无限画布、大量文字，DOM 方案性能不够 |
| 后端路由 | Hono | 轻量，Workers 生态成熟 |
| 消息校验 | valibot（或 zod） | 服务器必须校验所有入站消息 |
| 测试 | Vitest + `@cloudflare/vitest-pool-workers`；Playwright 移动端模拟 | 规则单测、DO 集成测试、端到端 |
| 字体 | 系统字体栈（宋体/楷体/Noto Serif CJK），首版不加载 Web 字体 | 避免数 MB 中文字体拖慢首屏 |
| 人机验证 | Cloudflare Turnstile（注册、登录失败多次后） | 免费，防批量注册 |

---

## 2. 游戏规则（最终版，写入 `shared/rules.ts`）

### 2.1 坐标

- 整数网格，横排向右 (+x)，竖排向下 (+y)，`anchor` 为首字格。
- 坐标范围限制 `|x|,|y| ≤ 2000`。

### 2.2 输入规范化

1. NFC 归一；去掉空白和中英文标点。
2. 剩余字符必须全部是汉字（`\p{Script=Han}`），否则拒绝（提示"只能输入汉字"）。
3. 按码点拆字（`Array.from`），正确处理扩展区生僻字。
4. 长度 2–20 字。
5. 繁简、异体**不归一**，严格按字符比较（规则说明页写明）。

### 2.3 网格结构

由于同向禁止共格，每格最多同时属于一条横句和一条竖句：

```ts
type Cell = { char: string; h?: LineId; v?: LineId }
type Grid = Map<string /* "x,y" */, Cell>
```

### 2.4 `checkPlacement(candidate, grid, ignoreLineId?)`

对候选诗句（移动/旋转时忽略自身 `ignoreLineId`）：

| 检查 | 失败原因码 |
|---|---|
| 每格：已有字且不同 | `CHAR_CONFLICT` |
| 每格：已有字相同，但该格已有**同方向**的句子 | `SAME_DIR_OVERLAP` |
| 至少占用 1 个新空格 | `NO_NEW_CELL` |
| 首字前一格、末字后一格不得有**同方向**句子（禁止首尾相接） | `END_TO_END` |
| 坐标越界 | `OUT_OF_BOUNDS` |

返回 `{ ok, conflicts: Array<{x,y,reason}>, shares: Array<{x,y}> }`，前端据此画红格/交叉标识。

平行贴邻（上下两条横句紧挨）允许，用每句的淡色胶囊底色区分归属。

### 2.5 单元测试必须覆盖

原位重复放置、完全包含、部分同向重叠、首尾相接、十字交叉、同句多次出现同一字、移动时与自身旧位置重叠、旋转（以拿起的字为支点）、扩展区汉字、边界坐标。

---

## 3. 账号与权限

### 3.1 账号

- **用户名 + 密码**注册登录。不依赖邮件或短信服务，国内用户也能用。
- 密码哈希：WebCrypto PBKDF2-SHA256，每用户独立盐（迭代次数取 Workers 支持的上限）。
- 注册时生成一次性**恢复码**并要求用户保存，用于找回密码，避免"忘记密码 = 丢存档"。
- 会话：随机 32 字节令牌，D1 只存其 SHA-256；`HttpOnly; Secure; SameSite=Lax` Cookie，30 天滑动续期。
- WebSocket 与页面同源，握手时 Worker 校验 Cookie，再把 `userId` 转交给 DO。
- 登录失败限速；注册时校验 Turnstile。

### 3.2 房间角色

| 能力 | 房主 | 成员 |
|---|---|---|
| 放置诗句 | ✓ | ✓ |
| 移动/旋转/删除**自己的**诗句 | ✓ | ✓ |
| 移动/旋转/删除**他人的**诗句 | ✓ | 房间设置开启时 ✓（默认关） |
| 撤销自己的操作 | ✓ | ✓ |
| 改房名、锁定房间（只读）、重置邀请码、踢人 | ✓ | ✗ |
| 删除 / 恢复房间 | ✓ | ✗ |
| 退出房间（从自己列表移除） | — | ✓ |

### 3.3 加入方式

- 房主分享邀请链接 `https://<域名>/r/<roomId>?c=<邀请码>`。
- 打开链接的人须先登录，登录后自动加入，并出现在"我加入的"列表中。
- 首版不支持访客，因为没有账号就无法记录加入历史。

---

## 4. 数据存储

### 4.1 D1（全局索引）

```sql
users(id TEXT PK, username TEXT UNIQUE, pw_hash, pw_salt, recovery_hash, created_at)
sessions(token_hash TEXT PK, user_id, expires_at, created_at)
rooms(id TEXT PK, owner_id, name, created_at, last_active_at, line_count,
      member_count, deleted_at NULL, purge_at NULL, last_backup_at NULL)
room_members(room_id, user_id, role, joined_at, last_visit_at, PRIMARY KEY(room_id,user_id))
-- 索引：rooms(owner_id), room_members(user_id, last_visit_at)
```

D1 只是**索引和镜像**：房间列表从这里读，但房间内容与权限以 RoomDO 为准。每次连接房间时，Worker 都会 upsert 一次 `room_members`，即使某次写 D1 失败，下次连接也会自动补齐。

### 4.2 RoomDO SQLite（房间真相）

```sql
meta(key TEXT PK, value TEXT)          -- schema_version, room_id, name, owner_id, settings, locked, deleted_at
members(user_id PK, role, username, joined_at)
lines(id TEXT PK, text, orientation, x, y, author_id,
      version INTEGER, created_at, updated_at, deleted_at NULL)
ops(seq INTEGER PK AUTOINCREMENT, op_id TEXT UNIQUE, user_id, kind, payload_json, ts)
```

- 删除诗句为**软删除**（`deleted_at`），撤销时可以恢复原 id，也便于事后救援。
- `ops` 是只追加的操作日志：支持断线重连补发、审计和数据回放。每条约 200 B，10 万条约 20 MB，可以全量保留。
- 构造函数中用 `blockConcurrencyWhile` 执行按 `schema_version` 递增的迁移，再从 `lines` 重建内存网格。
- 单房上限：未删除诗句 5000 条、成员 50 人。

### 4.3 防丢存档的四道保险

| 层 | 机制 | 覆盖的风险 |
|---|---|---|
| 1 | 写入后才 ack；`op_id` 幂等去重；客户端未确认的操作会持久化到 localStorage，重连后重发 | 网络抖动、页面刷新、重复提交 |
| 2 | DO SQLite 自带 30 天 PITR（时间点恢复，默认开启） | 程序 bug 写坏数据 |
| 3 | D1 Time Travel（30 天） | 账号或索引数据误操作 |
| 4 | 每日 Cron：对有活动的房间调用 `exportSnapshot()`，写入 R2 `backups/rooms/<id>/<date>.json.gz`；同时导出 D1 表。保留最近 30 份日备份 + 永久月备份 | 超过 30 天的问题、灾难恢复 |

另外准备一个**管理恢复脚本**：从 R2 快照或 PITR 书签恢复指定房间，并在预发布环境演练至少一次。

### 4.4 删除房间

1. 房主在设置里删除，需输入房间名确认。
2. 软删除：D1 和 DO 都标记 `deleted_at`，`purge_at = +30 天`。房间从所有人的列表中消失，在线成员收到"房间已被房主删除"并断开。
3. 房主在"最近删除"里 30 天内可以一键恢复。
4. 到期后，DO alarm 执行 `ctx.storage.deleteAll()`，Cron 清理 D1 行和 R2 备份，彻底删除。

---

## 5. 实时协议（WebSocket，JSON）

### 5.1 客户端 → 服务器

```ts
{ t: "hello", lastSeq: number | null }
{ t: "op", opId: string, op: Op }        // opId 由客户端生成（UUID），用于幂等去重
{ t: "presence", p: Presence }           // 限频 5Hz，不落盘
{ t: "ping" }

type Op =
  | { kind: "place",  text, orientation, x, y }
  | { kind: "move",   lineId, baseVersion, orientation, x, y }   // 移动与旋转合一
  | { kind: "delete", lineId, baseVersion }
  | { kind: "restore", lineId }                                   // 撤销删除
```

### 5.2 服务器 → 客户端

```ts
{ t: "snapshot", seq, lines, members, room }       // 首次连接或落后太多时发送
{ t: "ops", from, ops: Array<{ seq, userId, op, result }> }  // 增量（含补发）
{ t: "ack", opId, seq, line }                      // 自己的操作成功
{ t: "reject", opId, reason, conflicts? }          // 失败：冲突、版本过期、无权限、限频、超上限
{ t: "presence", userId, p }
{ t: "room", event: "renamed" | "locked" | "deleted" | "kicked" | ... }
```

### 5.3 RoomDO 处理一条 op

```
1. op_id 已存在 → 重发原 ack，结束（幂等）
2. 检查成员身份、权限、锁定状态、限频（每用户每秒 3 次）、房间上限
3. 规范化文本；move/delete 校验 baseVersion == 当前 version，否则 VERSION_STALE
4. checkPlacement(候选, grid, 自身id)
5. 一个事务内：写 lines + 插入 ops（得到 seq）
6. 更新内存网格 → 广播 ops → 给发起者回 ack
7. 防抖 alarm（60s）：把 line_count、last_active_at 同步到 D1
```

### 5.4 重连

- 客户端带上 `lastSeq` 发 `hello`。服务器在 `ops` 中补发 `seq > lastSeq` 的操作；差距超过 1000 条时直接发 snapshot。
- 使用 WebSocket Hibernation API（`ctx.acceptWebSocket` + `serializeAttachment` 保存 userId），房间空闲时 DO 休眠，不产生持续费用。
- 客户端：指数退避重连；页面回到前台（`visibilitychange`）时立即检查连接；断线期间顶部显示"连接中…"横幅，禁用"确认放置"，但保留待定诗句。

### 5.5 撤销/重做（每人只撤销自己的操作）

- 客户端维护自己的撤销栈，会话内有效，刷新后清空。
- 撤销 = 发送反向 op：place → delete，delete → restore，move → 带新 baseVersion 移回原位。
- 反向 op 同样走完整校验。该句已被他人改动、或原位置已被占时，拒绝并提示"无法撤销：该位置已有变化"，并从栈中移除这一项。

### 5.6 在线状态（Presence）

- 显示在线成员头像列表。
- 别人拿起或拖动诗句时，在盘面上显示半透明的"影子块"加昵称，减少两人抢同一块地方。这只是提示，不加锁，最终以服务器裁决为准。

---

## 6. 前端交互（手机 Web）

### 6.1 页面

`/login`，`/register`，`/`（我创建的 / 我加入的 / 最近删除），`/r/:roomId`（盘面），房间设置抽屉。

### 6.2 手势状态机（盘面）

| 起手 | 判定 | 结果 |
|---|---|---|
| 单指按在待定诗句块上 | 立即 | 拖动待定块 |
| 单指按在已放诗句上，静止 400ms | 长按后移动手指 | **拿起**该句（进入待定态，原位显示虚影） |
| 同上 | 长按后直接松手 | 径向菜单：拿起 / 删除 / 查看作者 |
| 单指按在空白处，静止 400ms | 长按 | 就地输入框（锚定该格） |
| 单指按在已有字上，静止 400ms 后松手 | 长按 | 菜单中多一项"以此字接句"：输入后自动对齐这个字 |
| 单指移动超过阈值 | — | 平移视野 |
| 双指 | — | 缩放（0.25×–3×）+ 平移 |
| 双击 | — | **不使用** |

浏览器默认行为全部屏蔽：`touch-action:none`、拦截 `gesturestart`、`user-select:none`、`-webkit-touch-callout:none`、`overscroll-behavior:none`，并适配 `safe-area-inset-*`。

### 6.3 统一的"待定态"放置流程

新诗句和拿起的已放诗句共用这一流程：

1. 底栏输入后点"生成"，诗句块出现在视野中心，进入待定态。也可以从底栏拖出。
2. 待定块显示在手指上方，有固定偏移；拖动时吸附网格，实时调用 `checkPlacement` 显示正常格、交叉格和红色冲突格。
3. 拖到屏幕边缘时视野自动平移。
4. 待定块旁浮出 `[横/竖] [✓] [✕]`。切换横竖时以**拿起的那个字**为支点；拖动过程中锁定形态。
5. 点 ✓ 后发送 op，块进入"提交中"状态（半透明）：
   - 收到 ack → 落定；
   - 收到 reject → 留在原地，冲突格闪烁并给出轻提示，玩家可继续调整。
6. 点 ✕ 或把块拖回底栏 → 取消；拿起的句子回到原位。

### 6.4 软键盘

- 用 `visualViewport` 监听可视区，输入栏始终贴在键盘上方。
- 就地输入时自动平移盘面，让目标格位于可视区上方三分之一处。
- 正确处理 `compositionstart/end`：中文组字过程中不响应回车。
- 放置后输入栏**不自动收起**，便于连续输入；有手动收起按钮。
- 输入中的文本实时存入 localStorage，刷新不丢。

### 6.5 渲染

- Canvas 2D，按 `devicePixelRatio` 缩放；视口裁剪：网格按 32×32 分块建空间索引。
- 视觉：宣纸底色，句子用淡胶囊底色区分归属；交叉格加细描边；自己的句子与他人的句子用不同底色深浅区分。
- 缩得很小（< 0.5×）时文字改为色块，保证全览流畅。
- 顶栏：返回、房间名、在线人数、撤销、重做、全览、设置。

---

## 7. 目录结构

```
shared/      rules.ts  protocol.ts(消息 schema)  types.ts
worker/      index.ts(Hono)  auth.ts  rooms.ts  room-do.ts  backup.ts(cron)  limits.ts
client/      main.tsx  pages/  board/(camera, renderer, gestures, hit-test)
             placement/(待定态状态机)  net/(socket, store, pending-queue)  ui/
migrations/  D1 迁移 SQL
test/        rules.test.ts  room-do.test.ts  e2e/
wrangler.jsonc  vite.config.ts  package.json  .gitignore
```

---

## 8. 实施阶段

| 阶段 | 内容 | 完成标准 |
|---|---|---|
| **P0 工程与部署管道** | `.gitignore`（含 `.env`）、脚手架、Wrangler 配置（D1、RoomDO 的 `new_sqlite_classes` 迁移、Cron、R2）、自定义域名、一键部署脚本 | Hello 页面和 DO 回显 WebSocket 部署到线上，手机可以访问 |
| **P1 规则引擎** | `shared/rules.ts` 加完整单测 | 第 2.5 节的用例全部通过 |
| **P2 账号与房间 API** | 注册、登录、恢复码、会话、建房、房间列表、邀请加入、删除与恢复、Turnstile | API 集成测试通过 |
| **P3 RoomDO** | SQLite 表与迁移、op 处理管线、幂等、版本校验、权限、限频、Hibernation、补发与快照、软删除与 purge alarm | DO 集成测试：并发冲突、重复 opId、断线补发、权限越界、删房 |
| **P4 盘面基础** | 相机、Canvas 渲染、手势状态机、视口裁剪、浏览器默认行为屏蔽 | iOS Safari 和 Android Chrome 上拖动、缩放流畅（目标 60fps，2000 句） |
| **P5 放置交互** | 底栏、待定态、拖动预览、边缘平移、横竖切换、拿起、删除、以此字接句、撤销/重做、软键盘适配 | 单人房间完整可玩 |
| **P6 联机整合** | socket 层、待确认队列持久化、乐观"提交中"状态、在线状态与影子块、房间事件、断线横幅 | 两台手机同房实时游玩；断网后重连，状态一致且不丢操作 |
| **P7 备份与运维** | 每日 R2 快照、D1 导出、恢复脚本并演练、数据上限、Workers Observability 日志与告警 | 演练：从 R2 快照把房间恢复成功 |
| **P8 真机验收与上线** | iOS Safari、Android Chrome、**微信内置浏览器**、国内网络实测；修复与性能调优 | 验收清单全部通过后正式开放 |

P1 完成后，P2 和 P4 可以并行。

---

## 9. 部署与环境前置条件（需要你处理的事项）

1. **API 令牌即将过期**：`.env` 中的令牌经验证有效，但 **2026-12-12 过期**，需要换一个长期令牌。所需权限：
   Workers Scripts:Edit、D1:Edit、Workers R2 Storage:Edit、Workers Routes/Custom Domains:Edit（以及对应 zone 的 DNS:Edit）。
2. **变量名**：Wrangler 读取 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`。部署脚本会把 `.env` 中的 `CF_SECRET_ID`、`CF_ACCOUNT_ID` 映射过去，也可以直接改名。
3. **`.env` 尚未被 gitignore**：P0 第一步就加，防止令牌被提交。
4. **R2 未启用**：需要在 Cloudflare 控制台手动开通（有免费额度），否则无法做第 4 道备份。
5. **域名**：账号下有 `lionhao.top`，建议部署到 `jianbing.lionhao.top`。`*.workers.dev` 在国内访问较差，微信内打开也容易被拦。
6. **套餐**：目前看是免费套餐。SQLite DO 免费额度为每天 10 万行写入，每次操作约写 3–5 行，即每天约 2 万次操作，足够内测；玩家增多后升级 Workers Paid（每月 5 美元）。
7. **国内访问**：Cloudflare 免费网络在国内延迟和稳定性一般，P8 需要实测。若不可接受，再评估其他方案。

---

## 10. 后续版本（不在本计划内）

竞争模式（需另行设计裁判机制）、访客只读链接、举报与内容审核后台、房间回放（基于 ops 日志）、导出长图分享、邮箱绑定。
