// 每个房间一个 SQLite Durable Object：房间内容与权限的唯一真相。
import { DurableObject } from "cloudflare:workers";
import * as v from "valibot";
import { t } from "../shared/i18n";
import type { BoardSize, Orientation } from "../shared/rules";
import {
  ClientMsgSchema,
  FIRST_ROOM_BOARD,
  LIMITS,
  sortBoards,
  type BoardInfo,
  type Line,
  type Member,
  type Op,
  type OpEvent,
  type Presence,
  type Role,
  type RoomSettings,
  type RoomBoards,
  type RoomSummary,
  type ServerMsg,
} from "../shared/protocol";
import { BoardLines, evaluateLineOp, rejectLineOp } from "../shared/line-ops";
import { randomId } from "./util";
import { d1Limit, nextD1Day } from "./d1";
import { readUsernames } from "./usernames";

interface Attachment {
  userId: string;
  boardId?: string;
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

type BoardOptions = { width: number | null; height: number | null; deduplicate: number };

function boardOptions({ width, height, deduplicate }: BoardOptions) {
  const size = width === null || height === null ? undefined : { width, height };
  return { size, deduplicateLines: Boolean(deduplicate) };
}

const SCHEMA_VERSION = 5;
const SYNC_DELAY_MS = 30_000;
const INDEX_RETRY_MS = 5 * 60_000;
const DAY = 86_400_000;
const SNAPSHOT_GAP = 1000;
const MAX_MSG_BYTES = 4096;

export type RoomErr = { ok: false; error: string; status: number };
export type RoomResult<T = {}> = ({ ok: true } & T) | RoomErr;
type IndexStatus = { indexPending?: boolean };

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

export class RoomDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private content = new BoardLines();
  private room: RoomSettings | null = null;
  private members = new Map<string, Member>();
  private seq = 0;
  private activeBoardId: string = FIRST_ROOM_BOARD.id;
  private activeOptions: Pick<BoardInfo, "size" | "deduplicateLines"> = { deduplicateLines: false };
  private boardLinesLoaded = false;
  private deletedAt: number | null = null;
  private purgeAt: number | null = null;
  private purgedRoomId: string | null = null;
  private buckets = new Map<string, { tokens: number; at: number }>();
  private lastPresence = new Map<string, number>();
  private indexVersion = 0;
  private indexWrite = Promise.resolve(true);
  private memberNameRefresh = Promise.resolve();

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
    if (cur >= SCHEMA_VERSION) return;
    this.ctx.storage.transactionSync(() => {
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
      if (cur < 2) {
        this.sql.exec(`CREATE TABLE boards (id TEXT PRIMARY KEY, name TEXT NOT NULL);
          ALTER TABLE lines ADD COLUMN board_id TEXT NOT NULL DEFAULT '${FIRST_ROOM_BOARD.id}';
          ALTER TABLE ops ADD COLUMN board_id TEXT NOT NULL DEFAULT '${FIRST_ROOM_BOARD.id}';
          CREATE INDEX lines_board ON lines (board_id, deleted);
          CREATE INDEX ops_board ON ops (board_id, seq);`);
        this.sql.exec(`INSERT INTO boards (id, name) VALUES (?, ?)`, FIRST_ROOM_BOARD.id, FIRST_ROOM_BOARD.name);
      }
      if (cur < 3) {
        this.sql.exec(`ALTER TABLE boards ADD COLUMN created_at INTEGER`);
        const room = this.getMeta<RoomSettings>("room");
        if (room) this.sql.exec(`UPDATE boards SET created_at = ? WHERE id = ?`, room.createdAt, FIRST_ROOM_BOARD.id);
      }
      if (cur < 4) {
        this.sql.exec(`ALTER TABLE boards ADD COLUMN width INTEGER;
          ALTER TABLE boards ADD COLUMN height INTEGER;`);
      }
      if (cur < 5) {
        this.sql.exec(`ALTER TABLE boards ADD COLUMN deduplicate INTEGER NOT NULL DEFAULT 0`);
      }
      this.setMeta("schema_version", SCHEMA_VERSION);
    });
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
    this.purgedRoomId = this.getMeta<string>("purged_room_id");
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
    this.selectBoard(this.getMeta<string>("active_board_id") ?? FIRST_ROOM_BOARD.id);
    this.seq = this.sql.exec<{ seq: number }>(`SELECT seq FROM sqlite_sequence WHERE name = 'ops'`).toArray()[0]?.seq ?? 0;
  }

  private selectBoard(boardId: string) {
    this.activeBoardId = boardId;
    this.activeOptions = { deduplicateLines: false };
    this.boardLinesLoaded = false;
    this.content = new BoardLines();
  }

  private readLines(boardId: string) {
    return this.sql.exec<LineRow>(`SELECT * FROM lines WHERE board_id = ? AND deleted = 0`, boardId);
  }

  private loadBoardLines() {
    // 房间列表唤醒对象时只读元数据，联机落子或发送棋盘快照时再加载诗句。
    if (this.boardLinesLoaded) return;
    this.activeOptions = boardOptions(this.sql.exec<BoardOptions>(
      `SELECT width, height, deduplicate FROM boards WHERE id = ?`, this.activeBoardId,
    ).one());
    for (const r of this.readLines(this.activeBoardId)) {
      this.content.apply(rowToLine(r));
    }
    this.boardLinesLoaded = true;
  }

  private saveLine(line: Line) {
    this.sql.exec(
      `INSERT INTO lines (id, text, o, x, y, author_id, version, created_at, updated_at, deleted, board_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      this.activeBoardId,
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

  async init(room: RoomSettings, owner: { userId: string; username: string }, size?: BoardSize, deduplicateLines = false): Promise<RoomResult> {
    if (this.room) return { ok: true };
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.setMeta("room", room);
      this.sql.exec(`UPDATE boards SET created_at = ?, width = ?, height = ?, deduplicate = ? WHERE id = ?`,
        room.createdAt, size?.width ?? null, size?.height ?? null, Number(deduplicateLines), FIRST_ROOM_BOARD.id);
      this.saveMember({ userId: owner.userId, username: owner.username, role: "owner", joinedAt: now });
    });
    this.load();
    return { ok: true };
  }

  private ensureAlive(): RoomErr | null {
    if (!this.room) return { ok: false, error: t("worker.roomNotFound"), status: 404 };
    if (this.deletedAt) return { ok: false, error: t("worker.roomDeleted"), status: 410 };
    return null;
  }

  async listState(userId: string): Promise<Omit<RoomSummary, "ownerName" | "lineCount" | "lastActiveAt"> | null> {
    const room = this.room;
    const member = this.members.get(userId);
    if (!room || !member) return null;
    const { deletedAt, purgeAt } = this;
    if (deletedAt !== null && (member.role !== "owner" || purgeAt === null || purgeAt <= Date.now())) return null;
    return {
      id: room.id,
      name: room.name,
      ownerId: room.ownerId,
      role: member.role,
      memberCount: this.members.size,
      createdAt: room.createdAt,
      deletedAt,
      purgeAt,
    };
  }

  async preview(code: string): Promise<RoomResult<{ name: string; owner: Member; memberCount: number }>> {
    const dead = this.ensureAlive();
    if (dead) return dead;
    const room = this.room!;
    if (code !== room.inviteCode) return { ok: false, error: t("worker.invalidInvite"), status: 403 };
    return { ok: true, name: room.name, owner: this.members.get(room.ownerId)!, memberCount: this.members.size };
  }

  private boardState(): RoomBoards {
    const boards = this.sql.exec<Omit<BoardInfo, "size" | "deduplicateLines"> & BoardOptions>(`
      SELECT b.id, b.name, b.width, b.height, b.deduplicate, b.created_at AS createdAt,
        (SELECT count(*) FROM lines WHERE board_id = b.id AND deleted = 0) AS lineCount,
        (SELECT ts FROM ops WHERE board_id = b.id ORDER BY seq DESC LIMIT 1) AS savedAt
      FROM boards b ORDER BY b.rowid
    `).toArray().map(({ width, height, deduplicate, ...board }) => ({
      ...board, ...boardOptions({ width, height, deduplicate }),
    }));
    return { boards, activeBoardId: this.activeBoardId };
  }

  async viewBoard(userId: string, boardId: string): Promise<RoomResult<{ lines: Line[] }>> {
    const dead = this.ensureAlive();
    if (dead) return dead;
    if (!this.members.has(userId)) return { ok: false, error: t("worker.notRoomMember"), status: 403 };
    if (!this.sql.exec(`SELECT id FROM boards WHERE id = ?`, boardId).toArray().length) {
      return { ok: false, error: t("worker.boardNotFound"), status: 404 };
    }
    return { ok: true, lines: Array.from(this.readLines(boardId), rowToLine) };
  }

  async info(userId: string): Promise<RoomResult<{ room: RoomSettings; role: Role; members: Member[]; boardState: RoomBoards }>> {
    if (!this.deletedAt && this.members.has(userId)) await this.refreshAvailableMemberNames();
    const dead = this.ensureAlive();
    if (dead) return dead;
    const me = this.members.get(userId);
    if (!me) return { ok: false, error: t("worker.notRoomMember"), status: 403 };
    return { ok: true, room: this.room!, role: me.role, members: [...this.members.values()], boardState: this.boardState() };
  }

  async refreshOnlineMemberName(userId: string) {
    if (!this.deletedAt && this.members.has(userId) && this.ctx.getWebSockets().length) {
      await this.refreshMemberNames([userId]);
    }
  }

  private refreshMemberNames(ids = [...this.members.keys()]) {
    // 依次刷新，避免并发读取时旧用户名覆盖新用户名。
    const refresh = this.memberNameRefresh.then(async () => {
      if (!ids.length || !this.room || this.deletedAt) return;
      const results = await readUsernames(this.env.DB, ids);
      const updated = results.flatMap(({ id, username }) => {
        const member = this.members.get(id);
        return member && member.username !== username ? [{ ...member, username }] : [];
      });
      if (!updated.length) return;
      this.ctx.storage.transactionSync(() => {
        for (const member of updated) this.saveMember(member);
      });
      for (const member of updated) this.members.set(member.userId, member);
      this.broadcast({ t: "members", members: [...this.members.values()] });
    });
    this.memberNameRefresh = refresh.catch(() => {});
    return refresh;
  }

  private async refreshAvailableMemberNames() {
    try {
      await this.refreshMemberNames();
    } catch (error) {
      console.warn("room member names refresh skipped", this.room?.id, error);
    }
  }

  async join(userId: string, username: string, code: string): Promise<RoomResult<{ role: Role } & IndexStatus>> {
    const dead = this.ensureAlive();
    if (dead) return dead;
    const existing = this.members.get(userId);
    if (existing) {
      this.markIndexDirty(userId);
    } else {
      if (code !== this.room!.inviteCode) return { ok: false, error: t("worker.invalidInvite"), status: 403 };
      if (this.members.size >= LIMITS.maxMembersPerRoom) return { ok: false, error: t("worker.roomFull"), status: 409 };
      const m: Member = { userId, username, role: "member", joinedAt: Date.now() };
      this.ctx.storage.transactionSync(() => {
        this.saveMember(m);
        this.markIndexDirty(userId);
      });
      this.members.set(userId, m);
      this.broadcast({ t: "members", members: [...this.members.values()] });
    }
    return { ok: true, role: existing?.role ?? "member", indexPending: !(await this.syncChangedIndex()) };
  }

  private requireOwner(userId: string): RoomErr | null {
    const dead = this.ensureAlive();
    if (dead) return dead;
    if (this.room!.ownerId !== userId) return { ok: false, error: t("worker.ownerOnly"), status: 403 };
    return null;
  }

  async createBoard(userId: string, name: string, size?: BoardSize, deduplicateLines = false): Promise<RoomResult> {
    const err = this.requireOwner(userId);
    if (err) return err;
    if (this.sql.exec<{ count: number }>(`SELECT count(*) AS count FROM boards`).one().count >= LIMITS.maxBoardsPerRoom) {
      return { ok: false, error: t("worker.roomBoardsLimit"), status: 409 };
    }
    this.insertBoard(name, size, deduplicateLines);
    this.broadcast({ t: "boards", boardState: this.boardState() });
    await this.markDirty();
    return { ok: true };
  }

  private insertBoard(name: string, size?: BoardSize, deduplicateLines = false): string {
    const id = randomId(12);
    this.sql.exec(`INSERT INTO boards (id, name, created_at, width, height, deduplicate) VALUES (?, ?, ?, ?, ?, ?)`,
      id, name, Date.now(), size?.width ?? null, size?.height ?? null, Number(deduplicateLines));
    return id;
  }

  async updateBoard(userId: string, boardId: string, name?: string, deduplicateLines?: boolean): Promise<RoomResult> {
    const err = this.requireOwner(userId);
    if (err) return err;
    const updated = this.sql.exec<BoardOptions>(`UPDATE boards
      SET name = COALESCE(?, name), deduplicate = COALESCE(?, deduplicate)
      WHERE id = ? RETURNING width, height, deduplicate`,
      name ?? null, deduplicateLines === undefined ? null : Number(deduplicateLines), boardId).toArray()[0];
    if (!updated) return { ok: false, error: t("worker.boardNotFound"), status: 404 };
    if (boardId === this.activeBoardId) this.activeOptions = boardOptions(updated);
    this.broadcast({ t: "boards", boardState: this.boardState() });
    return { ok: true };
  }

  async deleteBoard(userId: string, boardId: string): Promise<RoomResult> {
    const err = this.requireOwner(userId);
    if (err) return err;

    const activeId = this.ctx.storage.transactionSync(() => {
      const removed = this.sql.exec(`DELETE FROM boards WHERE id = ? RETURNING id`, boardId);
      if (!removed.toArray().length) return null;
      this.sql.exec(`DELETE FROM lines WHERE board_id = ?`, boardId);
      this.sql.exec(`DELETE FROM ops WHERE board_id = ?`, boardId);
      if (boardId !== this.activeBoardId) return this.activeBoardId;

      const next = sortBoards(this.boardState().boards)[0]?.id ?? this.insertBoard(FIRST_ROOM_BOARD.name);
      this.setMeta("active_board_id", next);
      return next;
    });
    if (activeId === null) return { ok: false, error: t("worker.boardNotFound"), status: 404 };
    if (activeId !== this.activeBoardId) {
      this.selectBoard(activeId);
      this.lastPresence.clear();
    }
    this.broadcast({ t: "boards", boardState: this.boardState() });
    await this.markDirty();
    return { ok: true };
  }

  async activateBoard(userId: string, boardId: string): Promise<RoomResult> {
    const err = this.requireOwner(userId);
    if (err) return err;
    if (boardId === this.activeBoardId) return { ok: true };
    if (!this.sql.exec(`SELECT id FROM boards WHERE id = ?`, boardId).toArray().length) {
      return { ok: false, error: t("worker.boardNotFound"), status: 404 };
    }
    this.setMeta("active_board_id", boardId);
    this.selectBoard(boardId);
    this.lastPresence.clear();
    this.broadcast({ t: "boards", boardState: this.boardState() });
    await this.markDirty();
    return { ok: true };
  }

  async updateSettings(
    userId: string,
    patch: { name?: string; locked?: boolean; allowEditOthers?: boolean },
  ): Promise<RoomResult<{ room: RoomSettings } & IndexStatus>> {
    const err = this.requireOwner(userId);
    if (err) return err;
    const result = this.updateSettingsInternal(patch);
    if (!patch.name) return result;
    return { ...result, indexPending: !(await this.syncChangedIndex()) };
  }

  async resetInvite(userId: string): Promise<RoomResult<{ room: RoomSettings }>> {
    const err = this.requireOwner(userId);
    if (err) return err;
    return this.updateSettingsInternal({ inviteCode: randomId(8) });
  }

  private updateSettingsInternal(patch: Partial<RoomSettings>) {
    const room = { ...this.room!, ...patch };
    this.ctx.storage.transactionSync(() => {
      this.setMeta("room", room);
      if (patch.name !== undefined) this.markIndexDirty();
    });
    this.room = room;
    this.broadcast({ t: "room", room });
    return { ok: true as const, room };
  }

  async removeMember(actorId: string, targetId: string): Promise<RoomResult<IndexStatus>> {
    const dead = this.ensureAlive();
    if (dead) return dead;
    const isSelf = actorId === targetId;
    if (!isSelf && this.room!.ownerId !== actorId) return { ok: false, error: t("worker.ownerOnlyKick"), status: 403 };
    if (targetId === this.room!.ownerId) return { ok: false, error: t("worker.ownerCannotLeave"), status: 400 };
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`DELETE FROM members WHERE user_id = ?`, targetId);
      this.markIndexDirty(targetId);
    });
    if (this.members.delete(targetId)) {
      for (const ws of this.ctx.getWebSockets(targetId)) {
        this.send(ws, { t: "closed", reason: isSelf ? "not_member" : "kicked" });
        ws.close(4403, "removed");
      }
      this.broadcast({ t: "members", members: [...this.members.values()] });
      this.broadcastOnline();
    }
    return { ok: true, indexPending: !(await this.syncChangedIndex()) };
  }

  async softDelete(userId: string, confirmName: string): Promise<RoomResult<{ purgeAt: number }>> {
    if (!this.room) return { ok: false, error: t("worker.roomNotFound"), status: 404 };
    if (this.room.ownerId !== userId) return { ok: false, error: t("worker.ownerOnlyDeleteRoom"), status: 403 };
    if (confirmName !== this.room.name) return { ok: false, error: t("worker.roomNameMismatch"), status: 400 };
    if (this.purgeAt !== null) return { ok: true, purgeAt: this.purgeAt };
    const deletedAt = Date.now();
    const purgeAt = deletedAt + LIMITS.purgeDays * DAY;
    const failure = await this.setDeletion({ deletedAt, purgeAt });
    if (failure) return failure;
    return { ok: true, purgeAt };
  }

  async restoreRoom(userId: string): Promise<RoomResult> {
    if (!this.room) return { ok: false, error: t("worker.roomNotFound"), status: 404 };
    if (this.room.ownerId !== userId) return { ok: false, error: t("worker.ownerOnlyRestoreRoom"), status: 403 };
    if (this.purgeAt && this.purgeAt <= Date.now()) return { ok: false, error: t("worker.roomPurgeExpired"), status: 404 };
    if (this.deletedAt !== null) {
      const failure = await this.setDeletion(null);
      if (failure) return failure;
    }
    return { ok: true };
  }

  private async setDeletion(deletion: { deletedAt: number; purgeAt: number } | null): Promise<RoomErr | null> {
    // 同一次提交保存删除状态和同步闹钟，列表和进房都读取提交后的状态。
    const failure = await this.ctx.blockConcurrencyWhile<RoomErr | null>(async () => {
      const syncAt = Date.now() + SYNC_DELAY_MS;
      let current: number | null = null;
      let alarmChanged = false;
      try {
        current = await this.ctx.storage.getAlarm();
        alarmChanged = current === null || current > syncAt;
        if (alarmChanged) await this.ctx.storage.setAlarm(syncAt);
        this.ctx.storage.transactionSync(() => {
          if (deletion) {
            this.setMeta("deleted_at", deletion.deletedAt);
            this.setMeta("purge_at", deletion.purgeAt);
          } else {
            this.sql.exec(`DELETE FROM meta WHERE key IN ('deleted_at', 'purge_at')`);
          }
          this.markIndexDirty();
        });
      } catch (error) {
        // SQLite 事务已同步回滚；同时恢复原闹钟，避免留下无对应状态的定时任务。
        if (alarmChanged) {
          try {
            if (current === null) await this.ctx.storage.deleteAlarm();
            else await this.ctx.storage.setAlarm(current);
          } catch (rollbackError) {
            console.error("room deletion alarm rollback failed", rollbackError);
          }
        }
        // 在并发门之外返回错误，避免重置仍在使用的房间。
        console.error("room deletion failed", error);
        return { ok: false, error: t("worker.internalError"), status: 500 };
      }
      this.deletedAt = deletion?.deletedAt ?? null;
      this.purgeAt = deletion?.purgeAt ?? null;
      if (deletion) {
        for (const ws of this.ctx.getWebSockets()) {
          this.send(ws, { t: "closed", reason: "deleted" });
          ws.close(4410, "deleted");
        }
      }
      return null;
    });
    return failure;
  }

  /** 定时任务兜底：到期未清除的房间立即清除。 */
  async purgeIfDue(): Promise<boolean> {
    if (this.room) {
      if (!this.purgeAt || Date.now() < this.purgeAt) return false;
      const id = this.room.id;
      this.ctx.storage.transactionSync(() => {
        this.sql.exec(`DELETE FROM lines; DELETE FROM ops; DELETE FROM members; DELETE FROM boards;
                       DELETE FROM meta WHERE key NOT IN ('schema_version', 'index_retry_at')`);
        this.setMeta("purged_room_id", id);
      });
      for (const ws of this.ctx.getWebSockets()) ws.close(4410, "deleted");
      this.purgedRoomId = id;
      this.room = null;
      this.selectBoard(FIRST_ROOM_BOARD.id);
      this.members.clear();
      this.seq = 0;
      this.deletedAt = this.purgeAt = null;
      this.indexVersion++;
    }
    return this.syncChangedIndex();
  }

  // ---------------- 定时：同步 D1、到期清除 ----------------

  private async scheduleAlarm(at: number) {
    await this.ctx.storage.transaction(async (storage) => {
      const cur = await storage.getAlarm();
      if (cur === null || cur > at) await storage.setAlarm(at);
    });
  }

  private async markDirty() {
    this.markIndexDirty();
    await this.scheduleIndexSync();
  }

  private markIndexDirty(userId?: string) {
    if (userId) {
      const visits = this.getMeta<Record<string, number>>("pending_index_members") ?? {};
      visits[userId] = Date.now();
      this.setMeta("pending_index_members", visits);
    }
    if (!this.getMeta<boolean>("dirty")) this.setMeta("dirty", true);
    this.indexVersion++;
  }

  private async scheduleIndexSync() {
    const retryAt = this.getMeta<number>("index_retry_at") ?? 0;
    await this.scheduleAlarm(Math.max(Date.now() + SYNC_DELAY_MS, retryAt));
  }

  private async syncChangedIndex() {
    if (this.purgedRoomId || (this.room && this.getMeta<boolean>("dirty"))) await this.scheduleIndexSync();
    return this.syncIndex();
  }

  private syncIndex() {
    // RPC 和闹钟共用同一写入队列，避免旧快照覆盖新状态。
    const write = () => this.writeIndex();
    this.indexWrite = this.indexWrite.then(write, write);
    return this.indexWrite;
  }

  private async writeIndex(): Promise<boolean> {
    const purgedId = this.purgedRoomId;
    if (!purgedId && (!this.room || !this.getMeta<boolean>("dirty"))) return true;
    const now = Date.now();
    const retryAt = this.getMeta<number>("index_retry_at");
    if (retryAt && now < retryAt) {
      await this.scheduleAlarm(retryAt);
      return false;
    }
    const version = this.indexVersion;
    const id = purgedId ?? this.room!.id;
    try {
      if (purgedId) await this.env.DB.prepare(`DELETE FROM rooms WHERE id = ?`).bind(purgedId).run();
      else {
        const visits = this.getMeta<Record<string, number>>("pending_index_members") ?? {};
        await this.env.DB.batch(this.indexStatements(now, visits));
        // 成员写入索引后，补齐加入房间期间可能错过的改名。
        const indexedMembers = Object.keys(visits).filter((userId) => this.members.has(userId));
        if (indexedMembers.length) await this.refreshMemberNames(indexedMembers);
      }
    } catch (error) {
      console.warn("room index sync deferred", id, error);
      const now = Date.now();
      this.setMeta("index_retry_at", d1Limit(error) === "daily" ? nextD1Day(now) + SYNC_DELAY_MS : now + INDEX_RETRY_MS);
      await this.scheduleIndexSync();
      return false;
    }

    if (purgedId) {
      await this.ctx.storage.deleteAll();
      this.purgedRoomId = null;
    } else {
      this.sql.exec(`DELETE FROM meta WHERE key = 'index_retry_at'`);
      if (version === this.indexVersion) this.sql.exec(`DELETE FROM meta WHERE key IN ('dirty', 'pending_index_members')`);
    }
    return true;
  }

  private indexStatements(now: number, visits: Record<string, number>) {
    const { id, name } = this.room!;
    const { line_count } = this.sql.exec<{ line_count: number }>(`SELECT COUNT(*) AS line_count FROM lines WHERE deleted = 0`).one();
    const removed: string[] = [];
    const upserted: [string, Role, number, number][] = [];
    for (const [userId, visitedAt] of Object.entries(visits)) {
      const member = this.members.get(userId);
      if (member) upserted.push([userId, member.role, member.joinedAt, visitedAt]);
      else removed.push(userId);
    }

    const db = this.env.DB;
    const statements = [db.prepare(
      `UPDATE rooms SET name = ?, deleted_at = ?, purge_at = ?, line_count = ?, member_count = ?, last_active_at = ? WHERE id = ?`,
    ).bind(name, this.deletedAt, this.purgeAt, line_count, this.members.size, now, id)];
    if (removed.length) statements.push(db.prepare(
      `DELETE FROM room_members WHERE room_id = ? AND user_id IN (SELECT value FROM json_each(?))`,
    ).bind(id, JSON.stringify(removed)));
    if (upserted.length) statements.push(db.prepare(
      `INSERT INTO room_members (room_id, user_id, role, joined_at, last_visit_at)
       SELECT ?, value->>0, value->>1, value->>2, value->>3 FROM json_each(?) WHERE true
       ON CONFLICT(room_id, user_id) DO UPDATE SET role = excluded.role, joined_at = excluded.joined_at,
         last_visit_at = MAX(room_members.last_visit_at, excluded.last_visit_at)`,
    ).bind(id, JSON.stringify(upserted)));
    return statements;
  }

  async alarm() {
    if (this.purgeAt && Date.now() >= this.purgeAt) {
      await this.purgeIfDue();
      return;
    }
    await this.syncIndex();
    if (this.purgeAt) await this.scheduleAlarm(this.purgeAt);
  }

  // ---------------- WebSocket ----------------

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const userId = request.headers.get("X-JB-User-Id") ?? "";
    if (!this.deletedAt && this.members.has(userId)) await this.refreshAvailableMemberNames();
    const boardId = new URL(request.url).searchParams.get("board") || FIRST_ROOM_BOARD.id;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [userId]);
    server.serializeAttachment({ userId, boardId } satisfies Attachment);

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
        this.updateLastVisit(roomId, userId),
      );
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  private async updateLastVisit(roomId: string, userId: string) {
    try {
      const now = Date.now();
      await this.env.DB.prepare(`UPDATE room_members SET last_visit_at = MAX(last_visit_at, ?) WHERE room_id = ? AND user_id = ?`)
        .bind(now, roomId, userId)
        .run();
    } catch (error) {
      console.warn("room visit update skipped", roomId, error);
    }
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

    // 棋盘与连接绑定，切换期间和重连后的旧操作只能在原棋盘重发。
    if (this.boardOf(ws) !== this.activeBoardId) {
      this.send(ws, { t: "boards", boardState: this.boardState() });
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
        this.broadcast({ t: "presence", userId: att.userId, p: msg.p as Presence }, ws, this.activeBoardId);
        return;
      }
      case "op":
        return this.handleOp(ws, member, msg.opId, msg.op as Op);
    }
  }

  async webSocketClose(ws: WebSocket) {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (att && this.room) {
      const boardId = this.boardOf(ws);
      const stillOnline = this.ctx.getWebSockets(att.userId).some((s) => s !== ws && this.boardOf(s) === boardId);
      if (!stillOnline) this.broadcast({ t: "presence", userId: att.userId, p: null }, ws, boardId);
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

  private boardOf(ws: WebSocket): string {
    return (ws.deserializeAttachment() as Attachment | null)?.boardId ?? FIRST_ROOM_BOARD.id;
  }

  private broadcast(msg: ServerMsg, except?: WebSocket, boardId?: string) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || (boardId && this.boardOf(ws) !== boardId)) continue;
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
    if (!incremental) this.loadBoardLines();
    this.send(ws, {
      t: "welcome",
      full: !incremental,
      seq: incremental ? lastSeq! : this.seq,
      lines: incremental ? [] : [...this.content.lines.values()],
      room: this.room!,
      boardState: this.boardState(),
      members: [...this.members.values()],
      online: this.onlineUsers(),
      me: { userId: me.userId, role: me.role },
    });
    if (!incremental) return;
    const events = this.sql
      .exec<{ seq: number; user_id: string; kind: string; line_json: string }>(
        `SELECT seq, user_id, kind, line_json FROM ops WHERE board_id = ? AND seq > ? ORDER BY seq`,
        this.activeBoardId, lastSeq,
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
      .exec<{ seq: number; line_json: string; board_id: string }>(`SELECT seq, line_json, board_id FROM ops WHERE op_id = ?`, opId)
      .toArray()[0];
    if (dup) {
      if (dup.board_id === this.activeBoardId) this.send(ws, { t: "ack", opId, seq: dup.seq, line: JSON.parse(dup.line_json) });
      else this.send(ws, { t: "reject", opId, reason: "BAD_STATE", message: t("worker.opWrongBoard") });
      return;
    }

    this.loadBoardLines();
    const result = this.room!.locked && member.role !== "owner" ? rejectLineOp("LOCKED")
      : !this.takeToken(member.userId) ? rejectLineOp("RATE_LIMIT")
      : evaluateLineOp(op, {
        ...this.activeOptions,
        content: this.content,
        findDeletedLine: (id) => this.findDeletedLine(id),
        canEdit: (line) => this.canEdit(member, line),
        newLineId: () => randomId(12),
        userId: member.userId,
        now: Date.now(),
      });
    if (!result.ok) {
      const { reason, message, conflicts } = result;
      this.send(ws, { t: "reject", opId, reason, message, conflicts });
      return;
    }
    const { line } = result;

    let seq = 0;
    this.ctx.storage.transactionSync(() => {
      this.saveLine(line);
      seq = this.sql
        .exec<{ seq: number }>(
          `INSERT INTO ops (op_id, user_id, kind, line_json, ts, board_id) VALUES (?, ?, ?, ?, ?, ?) RETURNING seq`,
          opId,
          member.userId,
          op.kind,
          JSON.stringify(line),
          line.updatedAt,
          this.activeBoardId,
        )
        .one().seq;
    });

    // 持久化成功后再更新内存与广播
    this.content.apply(line);
    this.seq = seq;

    this.send(ws, { t: "ack", opId, seq, line });
    this.broadcast({ t: "ops", events: [{ seq, userId: member.userId, kind: op.kind, line }] }, ws, this.activeBoardId);
    await this.markDirty();
  }

  private findDeletedLine(id: string): Line | undefined {
    const row = this.sql.exec<LineRow>(
      `SELECT * FROM lines WHERE id = ? AND board_id = ? AND deleted = 1`, id, this.activeBoardId,
    ).toArray()[0];
    return row ? rowToLine(row) : undefined;
  }
}
