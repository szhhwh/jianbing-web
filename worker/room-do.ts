// 每个房间一个 SQLite Durable Object：房间内容与权限的唯一真相。
import { DurableObject } from "cloudflare:workers";
import * as v from "valibot";
import {
  addToGrid,
  buildGrid,
  checkPlacement,
  normalizeText,
  removeFromGrid,
  REASON_TEXT,
  type Grid,
  type Orientation,
} from "../shared/rules";
import {
  ClientMsgSchema,
  LIMITS,
  REJECT_TEXT,
  type Line,
  type Member,
  type Op,
  type OpEvent,
  type Presence,
  type RejectReason,
  type Role,
  type RoomSettings,
  type ServerMsg,
} from "../shared/protocol";
import { randomId } from "./util";

interface Attachment {
  userId: string;
  username: string;
}

type LineRow = {
  id: string;
  text: string;
  o: string;
  x: number;
  y: number;
  author_id: string;
  version: number;
  created_at: number;
  updated_at: number;
  deleted: number;
};

const SCHEMA_VERSION = 1;
const SYNC_DELAY_MS = 30_000;
const SNAPSHOT_GAP = 1000;
const MAX_MSG_BYTES = 4096;

export type RoomErr = { ok: false; error: string; status: number };
export type RoomResult<T = {}> = ({ ok: true } & T) | RoomErr;

function rowToLine(r: LineRow): Line {
  return {
    id: r.id,
    text: r.text,
    o: r.o as Orientation,
    x: r.x,
    y: r.y,
    authorId: r.author_id,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    deleted: r.deleted === 1,
  };
}

class Rejection extends Error {
  constructor(
    public reason: RejectReason,
    public detail?: string,
    public conflicts?: import("../shared/rules").Conflict[],
  ) {
    super(reason);
  }
}

export class RoomDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private lines = new Map<string, Line>();
  private grid: Grid = new Map();
  private room: RoomSettings | null = null;
  private members = new Map<string, Member>();
  private seq = 0;
  private deletedAt: number | null = null;
  private purgeAt: number | null = null;
  private buckets = new Map<string, { tokens: number; at: number }>();
  private lastPresence = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      this.load();
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  // ---------------- 存储 ----------------

  private migrate() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    const cur = this.getMeta<number>("schema_version") ?? 0;
    if (cur < 1) {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS members (
          user_id TEXT PRIMARY KEY, username TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS lines (
          id TEXT PRIMARY KEY, text TEXT NOT NULL, o TEXT NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL,
          author_id TEXT NOT NULL, version INTEGER NOT NULL, created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS ops (
          seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL,
          kind TEXT NOT NULL, line_json TEXT NOT NULL, ts INTEGER NOT NULL);
      `);
    }
    if (cur < SCHEMA_VERSION) this.setMeta("schema_version", SCHEMA_VERSION);
  }

  private getMeta<T>(key: string): T | null {
    const row = this.sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = ?`, key).toArray()[0];
    return row ? (JSON.parse(row.value) as T) : null;
  }

  private setMeta(key: string, value: unknown) {
    this.sql.exec(
      `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key,
      JSON.stringify(value),
    );
  }

  private load() {
    this.room = this.getMeta<RoomSettings>("room");
    this.deletedAt = this.getMeta<number>("deleted_at");
    this.purgeAt = this.getMeta<number>("purge_at");
    this.members.clear();
    for (const r of this.sql.exec<{ user_id: string; username: string; role: string; joined_at: number }>(
      `SELECT * FROM members`,
    )) {
      this.members.set(r.user_id, {
        userId: r.user_id,
        username: r.username,
        role: r.role as Role,
        joinedAt: r.joined_at,
      });
    }
    this.lines.clear();
    for (const r of this.sql.exec<LineRow>(`SELECT * FROM lines WHERE deleted = 0`)) {
      this.lines.set(r.id, rowToLine(r));
    }
    this.grid = buildGrid(this.lines.values());
    this.seq = this.sql.exec<{ s: number | null }>(`SELECT MAX(seq) AS s FROM ops`).one().s ?? 0;
  }

  private saveLine(line: Line) {
    this.sql.exec(
      `INSERT INTO lines (id, text, o, x, y, author_id, version, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET text = excluded.text, o = excluded.o, x = excluded.x, y = excluded.y,
         version = excluded.version, updated_at = excluded.updated_at, deleted = excluded.deleted`,
      line.id,
      line.text,
      line.o,
      line.x,
      line.y,
      line.authorId,
      line.version,
      line.createdAt,
      line.updatedAt,
      line.deleted ? 1 : 0,
    );
  }

  private saveMember(m: Member) {
    this.sql.exec(
      `INSERT INTO members (user_id, username, role, joined_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET username = excluded.username, role = excluded.role`,
      m.userId,
      m.username,
      m.role,
      m.joinedAt,
    );
  }

  // ---------------- 管理 RPC（由 Worker 调用） ----------------

  async init(room: RoomSettings, owner: { userId: string; username: string }): Promise<RoomResult> {
    if (this.room) return { ok: true };
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.setMeta("room", room);
      this.saveMember({ userId: owner.userId, username: owner.username, role: "owner", joinedAt: now });
    });
    this.load();
    return { ok: true };
  }

  private ensureAlive(): RoomErr | null {
    if (!this.room) return { ok: false, error: "房间不存在", status: 404 };
    if (this.deletedAt) return { ok: false, error: "房间已被删除", status: 410 };
    return null;
  }

  async preview(code: string): Promise<RoomResult<{ name: string; memberCount: number }>> {
    const dead = this.ensureAlive();
    if (dead) return dead;
    if (code !== this.room!.inviteCode) return { ok: false, error: "邀请链接无效或已失效", status: 403 };
    return { ok: true, name: this.room!.name, memberCount: this.members.size };
  }

  async info(userId: string): Promise<RoomResult<{ room: RoomSettings; role: Role; members: Member[] }>> {
    const dead = this.ensureAlive();
    if (dead) return dead;
    const me = this.members.get(userId);
    if (!me) return { ok: false, error: "你不是该房间成员", status: 403 };
    return { ok: true, room: this.room!, role: me.role, members: [...this.members.values()] };
  }

  async join(userId: string, username: string, code: string): Promise<RoomResult<{ role: Role; memberCount: number }>> {
    const dead = this.ensureAlive();
    if (dead) return dead;
    const existing = this.members.get(userId);
    if (existing) return { ok: true, role: existing.role, memberCount: this.members.size };
    if (code !== this.room!.inviteCode) return { ok: false, error: "邀请链接无效或已失效", status: 403 };
    if (this.members.size >= LIMITS.maxMembersPerRoom) return { ok: false, error: "房间人数已满", status: 409 };
    const m: Member = { userId, username, role: "member", joinedAt: Date.now() };
    this.saveMember(m);
    this.members.set(userId, m);
    this.broadcast({ t: "members", members: [...this.members.values()] });
    await this.markDirty();
    return { ok: true, role: "member", memberCount: this.members.size };
  }

  private requireOwner(userId: string): RoomErr | null {
    const dead = this.ensureAlive();
    if (dead) return dead;
    if (this.room!.ownerId !== userId) return { ok: false, error: "只有房主可以这样做", status: 403 };
    return null;
  }

  async updateSettings(
    userId: string,
    patch: { name?: string; locked?: boolean; allowEditOthers?: boolean },
  ): Promise<RoomResult<{ room: RoomSettings }>> {
    const err = this.requireOwner(userId);
    if (err) return err;
    return this.updateSettingsInternal(patch);
  }

  async resetInvite(userId: string): Promise<RoomResult<{ room: RoomSettings }>> {
    const err = this.requireOwner(userId);
    if (err) return err;
    return this.updateSettingsInternal({ inviteCode: randomId(8) });
  }

  private updateSettingsInternal(patch: Partial<RoomSettings>): RoomResult<{ room: RoomSettings }> {
    const room = { ...this.room!, ...patch };
    this.setMeta("room", room);
    this.room = room;
    this.broadcast({ t: "room", room });
    return { ok: true, room };
  }

  async removeMember(actorId: string, targetId: string): Promise<RoomResult<{ memberCount: number }>> {
    const dead = this.ensureAlive();
    if (dead) return dead;
    const isSelf = actorId === targetId;
    if (!isSelf && this.room!.ownerId !== actorId) return { ok: false, error: "只有房主可以移出成员", status: 403 };
    if (targetId === this.room!.ownerId) return { ok: false, error: "房主不能离开自己的房间", status: 400 };
    if (!this.members.has(targetId)) return { ok: true, memberCount: this.members.size };
    this.sql.exec(`DELETE FROM members WHERE user_id = ?`, targetId);
    this.members.delete(targetId);
    for (const ws of this.ctx.getWebSockets(targetId)) {
      this.send(ws, { t: "closed", reason: isSelf ? "not_member" : "kicked" });
      ws.close(4403, "removed");
    }
    this.broadcast({ t: "members", members: [...this.members.values()] });
    this.broadcastOnline();
    await this.markDirty();
    return { ok: true, memberCount: this.members.size };
  }

  async softDelete(userId: string, purgeAt: number): Promise<RoomResult> {
    const err = this.requireOwner(userId);
    if (err) return err;
    this.deletedAt = Date.now();
    this.purgeAt = purgeAt;
    this.setMeta("deleted_at", this.deletedAt);
    this.setMeta("purge_at", purgeAt);
    for (const ws of this.ctx.getWebSockets()) {
      this.send(ws, { t: "closed", reason: "deleted" });
      ws.close(4410, "deleted");
    }
    await this.scheduleAlarm(purgeAt);
    return { ok: true };
  }

  async restoreRoom(userId: string): Promise<RoomResult> {
    if (!this.room) return { ok: false, error: "房间不存在", status: 404 };
    if (this.room.ownerId !== userId) return { ok: false, error: "只有房主可以恢复房间", status: 403 };
    if (!this.deletedAt) return { ok: true };
    this.deletedAt = null;
    this.purgeAt = null;
    this.sql.exec(`DELETE FROM meta WHERE key IN ('deleted_at', 'purge_at')`);
    await this.ctx.storage.deleteAlarm();
    return { ok: true };
  }

  /** 定时任务兜底：到期未清除的房间立即清除。 */
  async purgeIfDue(): Promise<boolean> {
    if (!this.room) return true;
    if (this.deletedAt && this.purgeAt && Date.now() >= this.purgeAt) {
      await this.purge();
      return true;
    }
    return false;
  }

  private async purge() {
    for (const ws of this.ctx.getWebSockets()) ws.close(4410, "deleted");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.room = null;
    this.lines.clear();
    this.grid.clear();
    this.members.clear();
    this.seq = 0;
    this.deletedAt = this.purgeAt = null;
  }

  // ---------------- 定时：同步 D1、到期清除 ----------------

  private async scheduleAlarm(at: number) {
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  private async markDirty() {
    if (!this.getMeta<boolean>("dirty")) this.setMeta("dirty", true);
    await this.scheduleAlarm(Date.now() + SYNC_DELAY_MS);
  }

  async alarm() {
    if (!this.room) return;
    if (this.deletedAt && this.purgeAt && Date.now() >= this.purgeAt) {
      await this.purge();
      return;
    }
    if (this.getMeta<boolean>("dirty")) {
      await this.env.DB.prepare(
        `UPDATE rooms SET line_count = ?, member_count = ?, last_active_at = ? WHERE id = ?`,
      )
        .bind(this.lines.size, this.members.size, Date.now(), this.room.id)
        .run();
      this.setMeta("dirty", false);
    }
    if (this.deletedAt && this.purgeAt) await this.ctx.storage.setAlarm(this.purgeAt);
  }

  // ---------------- WebSocket ----------------

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const userId = request.headers.get("X-JB-User-Id") ?? "";
    const username = decodeURIComponent(request.headers.get("X-JB-Username") ?? "");
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [userId]);
    server.serializeAttachment({ userId, username } satisfies Attachment);

    if (!this.room || this.deletedAt) {
      this.send(server, { t: "closed", reason: "deleted" });
      server.close(4410, "deleted");
    } else if (!this.members.has(userId)) {
      this.send(server, { t: "closed", reason: "not_member" });
      server.close(4403, "not member");
    } else {
      this.broadcastOnline();
      const roomId = this.room.id;
      this.ctx.waitUntil(
        this.env.DB.prepare(`UPDATE room_members SET last_visit_at = ? WHERE room_id = ? AND user_id = ?`)
          .bind(Date.now(), roomId, userId)
          .run()
          .catch(() => {}),
      );
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > MAX_MSG_BYTES) return;
    const att = ws.deserializeAttachment() as Attachment;
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    if ((data as { t?: string })?.t === "ping") return this.send(ws, { t: "pong" });
    const parsed = v.safeParse(ClientMsgSchema, data);
    if (!parsed.success) return;
    const msg = parsed.output;

    if (!this.room || this.deletedAt) {
      this.send(ws, { t: "closed", reason: "deleted" });
      ws.close(4410, "deleted");
      return;
    }
    const member = this.members.get(att.userId);
    if (!member) {
      this.send(ws, { t: "closed", reason: "not_member" });
      ws.close(4403, "not member");
      return;
    }

    switch (msg.t) {
      case "hello":
        return this.handleHello(ws, member, msg.lastSeq);
      case "presence": {
        const now = Date.now();
        const last = this.lastPresence.get(att.userId) ?? 0;
        if (now - last < 100) return;
        this.lastPresence.set(att.userId, now);
        this.broadcast({ t: "presence", userId: att.userId, p: msg.p as Presence }, ws);
        return;
      }
      case "op":
        return this.handleOp(ws, member, msg.opId, msg.op as Op);
    }
  }

  async webSocketClose(ws: WebSocket) {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (att && this.room) {
      const stillOnline = this.ctx.getWebSockets(att.userId).some((s) => s !== ws);
      if (!stillOnline) this.broadcast({ t: "presence", userId: att.userId, p: null }, ws);
      this.broadcastOnline(ws);
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws);
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // 连接已断开
    }
  }

  private broadcast(msg: ServerMsg, except?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(data);
      } catch {
        // ignore
      }
    }
  }

  private onlineUsers(except?: WebSocket): string[] {
    const set = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || ws.readyState !== WebSocket.OPEN) continue;
      const att = ws.deserializeAttachment() as Attachment | null;
      if (att && this.members.has(att.userId)) set.add(att.userId);
    }
    return [...set];
  }

  private broadcastOnline(except?: WebSocket) {
    this.broadcast({ t: "online", online: this.onlineUsers(except) }, except);
  }

  private handleHello(ws: WebSocket, me: Member, lastSeq: number | null) {
    const incremental = lastSeq !== null && lastSeq <= this.seq && this.seq - lastSeq <= SNAPSHOT_GAP;
    this.send(ws, {
      t: "welcome",
      full: !incremental,
      seq: incremental ? lastSeq! : this.seq,
      lines: incremental ? [] : [...this.lines.values()],
      room: this.room!,
      members: [...this.members.values()],
      online: this.onlineUsers(),
      me: { userId: me.userId, role: me.role },
    });
    if (!incremental) return;
    const events = this.sql
      .exec<{ seq: number; user_id: string; kind: string; line_json: string }>(
        `SELECT seq, user_id, kind, line_json FROM ops WHERE seq > ? ORDER BY seq`,
        lastSeq,
      )
      .toArray()
      .map(
        (r): OpEvent => ({
          seq: r.seq,
          userId: r.user_id,
          kind: r.kind as Op["kind"],
          line: JSON.parse(r.line_json),
        }),
      );
    if (events.length) this.send(ws, { t: "ops", events });
  }

  // ---------------- 操作裁决 ----------------

  private takeToken(userId: string): boolean {
    const now = Date.now();
    const b = this.buckets.get(userId) ?? { tokens: 6, at: now };
    b.tokens = Math.min(6, b.tokens + ((now - b.at) / 1000) * 3);
    b.at = now;
    this.buckets.set(userId, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  private canEdit(member: Member, line: Line) {
    return line.authorId === member.userId || member.role === "owner" || this.room!.allowEditOthers;
  }

  private async handleOp(ws: WebSocket, member: Member, opId: string, op: Op) {
    // 幂等：重复的 opId 直接重发原结果
    const dup = this.sql
      .exec<{ seq: number; line_json: string }>(`SELECT seq, line_json FROM ops WHERE op_id = ?`, opId)
      .toArray()[0];
    if (dup) {
      this.send(ws, { t: "ack", opId, seq: dup.seq, line: JSON.parse(dup.line_json) });
      return;
    }

    let line: Line;
    try {
      if (this.room!.locked && member.role !== "owner") throw new Rejection("LOCKED");
      if (!this.takeToken(member.userId)) throw new Rejection("RATE_LIMIT");
      line = this.applyOp(member, op);
    } catch (e) {
      if (!(e instanceof Rejection)) throw e;
      const message =
        e.detail ??
        (e.reason in REASON_TEXT
          ? REASON_TEXT[e.reason as keyof typeof REASON_TEXT]
          : REJECT_TEXT[e.reason as keyof typeof REJECT_TEXT]);
      this.send(ws, { t: "reject", opId, reason: e.reason, message, conflicts: e.conflicts });
      return;
    }

    const now = Date.now();
    let seq = 0;
    this.ctx.storage.transactionSync(() => {
      this.saveLine(line);
      seq = this.sql
        .exec<{ seq: number }>(
          `INSERT INTO ops (op_id, user_id, kind, line_json, ts) VALUES (?, ?, ?, ?, ?) RETURNING seq`,
          opId,
          member.userId,
          op.kind,
          JSON.stringify(line),
          now,
        )
        .one().seq;
    });

    // 持久化成功后再更新内存与广播
    const prev = this.lines.get(line.id);
    if (prev) removeFromGrid(this.grid, prev);
    if (line.deleted) {
      this.lines.delete(line.id);
    } else {
      this.lines.set(line.id, line);
      addToGrid(this.grid, line);
    }
    this.seq = seq;

    this.send(ws, { t: "ack", opId, seq, line });
    this.broadcast({ t: "ops", events: [{ seq, userId: member.userId, kind: op.kind, line }] }, ws);
    await this.markDirty();
  }

  /** 校验并计算操作后的诗句状态；失败抛出 Rejection。不写存储。 */
  private applyOp(member: Member, op: Op): Line {
    const now = Date.now();
    const check = (geom: { text: string; o: Orientation; x: number; y: number }, ignoreId?: string) => {
      const r = checkPlacement(geom, this.grid, ignoreId);
      if (!r.ok) throw new Rejection(r.reason!, undefined, r.conflicts);
    };

    switch (op.kind) {
      case "place": {
        const norm = normalizeText(op.text);
        if (!norm.ok) throw new Rejection("INVALID_TEXT", norm.error);
        if (this.lines.size >= LIMITS.maxLinesPerRoom) throw new Rejection("ROOM_FULL");
        const geom = { text: norm.text, o: op.o, x: op.x, y: op.y };
        check(geom);
        return {
          id: randomId(12),
          ...geom,
          authorId: member.userId,
          version: 1,
          createdAt: now,
          updatedAt: now,
          deleted: false,
        };
      }
      case "move": {
        const cur = this.lines.get(op.lineId);
        if (!cur) throw new Rejection("NOT_FOUND");
        if (!this.canEdit(member, cur)) throw new Rejection("FORBIDDEN");
        if (cur.version !== op.baseVersion) throw new Rejection("VERSION_STALE");
        let text = cur.text;
        if (op.text !== undefined) {
          const norm = normalizeText(op.text);
          if (!norm.ok) throw new Rejection("INVALID_TEXT", norm.error);
          text = norm.text;
        }
        if (cur.o === op.o && cur.x === op.x && cur.y === op.y && cur.text === text)
          throw new Rejection("BAD_STATE", "诗句没有变化");
        const geom = { text, o: op.o, x: op.x, y: op.y };
        check(geom, cur.id);
        return { ...cur, text, o: op.o, x: op.x, y: op.y, version: cur.version + 1, updatedAt: now };
      }
      case "delete": {
        const cur = this.lines.get(op.lineId);
        if (!cur) throw new Rejection("NOT_FOUND");
        if (!this.canEdit(member, cur)) throw new Rejection("FORBIDDEN");
        if (cur.version !== op.baseVersion) throw new Rejection("VERSION_STALE");
        return { ...cur, deleted: true, version: cur.version + 1, updatedAt: now };
      }
      case "restore": {
        if (this.lines.has(op.lineId)) throw new Rejection("BAD_STATE", "这句诗没有被删除");
        const row = this.sql.exec<LineRow>(`SELECT * FROM lines WHERE id = ?`, op.lineId).toArray()[0];
        if (!row) throw new Rejection("NOT_FOUND");
        const cur = rowToLine(row);
        if (!this.canEdit(member, cur)) throw new Rejection("FORBIDDEN");
        if (cur.version !== op.baseVersion) throw new Rejection("VERSION_STALE");
        if (this.lines.size >= LIMITS.maxLinesPerRoom) throw new Rejection("ROOM_FULL");
        check(cur);
        return { ...cur, deleted: false, version: cur.version + 1, updatedAt: now };
      }
    }
  }
}
