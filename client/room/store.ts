// 房间客户端状态：与 RoomDO 同步、待定诗句、待确认操作队列、撤销/重做。
import { t } from "../../shared/i18n";
import {
  axisOf,
  charsOf,
  flipped,
  indexInLine,
  reorient,
  rotateAround,
  rotated,
  step,
  type Axis,
  type BoardSize,
  type Orientation,
  type PlacementResult,
  REASON_TEXT,
  type LineReason,
} from "../../shared/rules";
import {
  FIRST_ROOM_BOARD,
  type BoardInfo, type Line, type Member, type Op, type Presence, type Role, type RoomBoards, type RoomSettings, type ServerMsg,
} from "../../shared/protocol";
import { BoardLines, evaluateLineOp } from "../../shared/line-ops";
import { api, ApiError } from "../api";
import { haptic } from "../ui/motion";
import { FIRST_LOCAL_BOARD_ID, GUEST_BOARD_ID, GuestBoardChanged, GuestBoardMissing, loadGuestBoard, saveGuestBoard } from "./guest-board";

/** 诗句变化事件：供盘面播放动画。settle=自己刚提交的待定块落定 */
export type LineEvent = { prev: Line | undefined; next: Line; settle: boolean; by: string | null };

export type ConnStatus = "connecting" | "open" | "reconnecting" | "ended" | "storage-error";
export type EndReason = "deleted" | "kicked" | "not_member";

export interface Pending {
  text: string;
  o: Orientation;
  x: number;
  y: number;
  /** 被抓住 / 作为旋转支点的字的下标 */
  grab: number;
  /** 拿起已放置诗句时的来源 */
  sourceId?: string;
  sourceVersion?: number;
  /** 以已有字接句：可在句中同字之间切换 */
  align?: { x: number; y: number; ch: string; indices: number[]; i: number };
  status: "edit" | "submit";
  opId?: string;
}

interface LineState {
  text: string;
  o: Orientation;
  x: number;
  y: number;
  deleted: boolean;
  version: number;
}

interface HistoryEntry {
  lineId: string;
  text: string;
  kind: Op["kind"];
  before: LineState | null;
  after: LineState;
}

type SubmitTag = { kind: "normal" } | { kind: "undo"; entry: HistoryEntry } | { kind: "redo"; entry: HistoryEntry };

interface Submitting {
  opId: string;
  op: Op;
  tag: SubmitTag;
  before: LineState | null;
  text: string;
}

const stateOf = (l: Line): LineState => ({
  text: l.text,
  o: l.o,
  x: l.x,
  y: l.y,
  deleted: l.deleted,
  version: l.version,
});

function newOpId() {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function boardStorageId(roomId: string, boardId: string) {
  const firstId = roomId === GUEST_BOARD_ID ? FIRST_LOCAL_BOARD_ID : FIRST_ROOM_BOARD.id;
  return boardId === firstId ? roomId : `${roomId}:${boardId}`;
}

export function clearBoardCache(roomId: string, boardId: string) {
  const id = boardStorageId(roomId, boardId);
  try {
    localStorage.removeItem(`jb:room:${id}`);
    localStorage.removeItem(`jb:room:${id}:draft`);
    localStorage.removeItem(`jb:cam:${id}`);
  } catch {
    // 棋盘存档已经删除，本地缓存可能无法访问。
  }
}

export class RoomStore {
  size?: BoardSize;
  deduplicateLines = false;
  private content = new BoardLines();
  get lines() { return this.content.lines; }
  get grid() { return this.content.grid; }

  countText(text: string, excludeId?: string) {
    return this.content.count(text, excludeId);
  }

  seq: number | null = null;
  room: RoomSettings | null = null;
  members: Member[] = [];
  online = new Set<string>();
  me: { userId: string; role: Role } | null = null;
  status: ConnStatus = "connecting";
  endReason: EndReason | null = null;
  synced = false;

  pending: Pending | null = null;
  pendingCheck: PlacementResult | null = null;
  dragging = false;

  /** 轻点选中的诗句及点中的格子 */
  selected: { lineId: string; x: number; y: number } | null = null;
  /** 最近一次被拒绝的时间（盘面据此抖动待定块） */
  shakeAt = 0;
  private lineListeners = new Set<(e: LineEvent) => void>();

  presences = new Map<string, Presence>();
  flash: { cells: Array<{ x: number; y: number }>; until: number } | null = null;

  undoStack: HistoryEntry[] = [];
  redoStack: HistoryEntry[] = [];
  private submitting = new Map<string, Submitting>();
  private guestDeleted = new Map<string, Line>();
  storageError = "";
  connectionError = "";
  guestBoardName = "";
  lastBoardEditAt: number | null = null;

  private ws: WebSocket | null = null;
  private connectionCheck: AbortController | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPresenceSent = 0;
  private listeners = new Set<() => void>();
  private disposed = false;
  private knownBoardIds = new Set<string>();
  boardDeleted = false;

  onToast: (msg: string, kind?: "info" | "error", action?: { label: string; run: () => void }) => void = () => {};
  onFirstSync: () => void = () => {};
  onBoards: (state: RoomBoards) => void = () => {};

  constructor(public readonly roomId: string, public readonly boardId: string, readonly readOnly = false) {
    if (!readOnly) this.restoreLocal();
  }

  preview(board: BoardInfo, lines: Line[]) {
    const view = new RoomStore(this.roomId, board.id, true);
    view.size = board.size;
    view.me = this.me;
    view.deduplicateLines = board.deduplicateLines;
    view.content = new BoardLines(lines);
    view.synced = true;
    return view;
  }

  get guest() {
    return this.roomId === GUEST_BOARD_ID;
  }

  get storageId() {
    return boardStorageId(this.roomId, this.boardId);
  }

  // ---------------- 订阅 ----------------

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onLine(fn: (e: LineEvent) => void) {
    this.lineListeners.add(fn);
    return () => this.lineListeners.delete(fn);
  }

  private emit() {
    this.persistLocal();
    for (const fn of this.listeners) fn();
  }

  // ---------------- 本地持久化（刷新不丢） ----------------

  private get storageKey() {
    return `jb:room:${this.storageId}`;
  }

  private persistLocal() {
    if (this.boardDeleted || this.readOnly) return;
    try {
      const p = this.pending;
      localStorage.setItem(
        this.storageKey,
        JSON.stringify({
          pending: p,
          submitting: this.guest ? undefined : [...this.submitting.values()].filter((s) => s.tag.kind === "normal"),
        }),
      );
    } catch {
      // 存储不可用时忽略
    }
  }

  private restoreLocal() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      if (!raw) return;
      const data = JSON.parse(raw) as { pending: Pending | null; submitting: Submitting[] };
      this.pending = data.pending ?? null;
      if (!this.guest) for (const s of data.submitting ?? []) this.submitting.set(s.opId, s);
    } catch {
      // ignore
    }
  }

  getDraft(): string {
    try {
      return localStorage.getItem(`${this.storageKey}:draft`) ?? "";
    } catch {
      return "";
    }
  }

  setDraft(text: string) {
    if (this.boardDeleted || this.readOnly) return;
    try {
      localStorage.setItem(`${this.storageKey}:draft`, text);
    } catch {
      // ignore
    }
  }

  // ---------------- 连接 ----------------

  connect() {
    if (this.readOnly) return;
    if (this.guest) {
      void this.connectGuest();
      return;
    }
    if (this.disposed || this.status === "ended" || !navigator.onLine) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.connectionCheck?.abort();
    if (this.connectionError) {
      this.connectionError = "";
      this.emit();
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/rooms/${this.roomId}/ws?board=${encodeURIComponent(this.boardId)}`);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      opened = true;
      this.retry = 0;
      this.send({ t: "hello", lastSeq: this.seq });
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('{"t":"ping"}');
      }, 25_000);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      try {
        this.handle(JSON.parse(e.data as string) as ServerMsg);
      } catch (err) {
        console.error(err);
      }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.closeSocket();
      if (e.code === 4403 || e.code === 4410 || this.status === "ended") {
        this.status = "ended";
        this.endReason ??= e.code === 4410 ? "deleted" : "not_member";
        this.emit();
        return;
      }
      this.markReconnecting();
      if (!opened && navigator.onLine) void this.checkConnectionFailure();
      else this.scheduleReconnect();
    };
  }

  private async checkConnectionFailure() {
    // 浏览器的 WebSocket API 无法读取升级失败时的 HTTP 响应。
    const check = new AbortController();
    this.connectionCheck = check;
    try {
      await api(`/api/rooms/${this.roomId}`, { cache: "no-store", signal: check.signal });
    } catch (error) {
      if (!check.signal.aborted && error instanceof ApiError && (error.status >= 500 || error.status === 401)) {
        this.connectionError = error.message;
        this.emit();
        return;
      }
    } finally {
      if (this.connectionCheck === check) this.connectionCheck = null;
    }
    if (!check.signal.aborted) this.scheduleReconnect();
  }

  pause() {
    if (this.guest || this.status === "ended") return;
    this.closeSocket();
    this.markReconnecting();
  }

  private closeSocket() {
    this.connectionCheck?.abort();
    this.connectionCheck = null;
    const ws = this.ws;
    this.ws = null;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    ws?.close();
  }

  private markReconnecting() {
    this.status = "reconnecting";
    this.online.clear();
    this.emit();
  }

  private scheduleReconnect() {
    if (this.disposed || this.retryTimer || !navigator.onLine) return;
    const delay = Math.min(10_000, 500 * 2 ** this.retry) * (0.7 + Math.random() * 0.6);
    this.retry++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  /** 页面回到前台或网络恢复时立即重连 */
  wake() {
    if (this.guest || this.status === "ended" || this.connectionCheck) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.retry = 0;
      this.connect();
    } else if (this.ws.readyState === WebSocket.OPEN) {
      this.ws.send('{"t":"ping"}');
    }
  }

  dispose() {
    this.disposed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.presenceTimer) clearTimeout(this.presenceTimer);
    this.closeSocket();
    this.listeners.clear();
  }

  private send(msg: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  get connected() {
    return this.status === "open" && (this.guest || (this.ws?.readyState === WebSocket.OPEN && navigator.onLine));
  }

  // ---------------- 游客棋盘 ----------------

  private async connectGuest() {
    this.status = "connecting";
    this.emit();
    try {
      const board = await loadGuestBoard(this.boardId);
      if (this.disposed) return;
      if (!board) {
        this.forgetRemovedBoard();
        this.storageError = t("store.guestBoardNotFound");
        this.status = "storage-error";
        this.emit();
        return;
      }
      this.guestBoardName = board.name;
      this.size = board.size;
      this.deduplicateLines = board.deduplicateLines;
      const userId = GUEST_BOARD_ID;
      this.me = { userId, role: "owner" };
      this.members = [{ userId, username: t("store.guestUsername"), role: "owner", joinedAt: 0 }];
      this.content = new BoardLines(board.lines);
      this.seq = board.seq;
      this.selected = null;
      this.undoStack = [];
      this.redoStack = [];
      this.guestDeleted.clear();
      const p = this.pending;
      if (p) {
        if ((p.opId && p.opId === board.lastOpId) || (p.sourceId && this.lines.get(p.sourceId)?.version !== p.sourceVersion)) {
          this.pending = null;
        } else {
          p.status = "edit";
          delete p.opId;
        }
      }
      this.synced = true;
      this.status = "open";
      this.recheck();
      this.emit();
      this.onFirstSync();
    } catch {
      if (this.disposed) return;
      this.storageError = t("store.localReadError");
      this.status = "storage-error";
      this.emit();
    }
  }

  private async submitGuest(sub: Submitting) {
    const { op, opId } = sub;
    const reject = (message: string) => {
      this.onReject(opId, message, "BAD_STATE");
      return false;
    };

    const result = evaluateLineOp(op, {
      size: this.size,
      deduplicateLines: this.deduplicateLines,
      content: this.content,
      findDeletedLine: (id) => this.guestDeleted.get(id),
      newLineId: () => opId,
      userId: GUEST_BOARD_ID,
      now: Date.now(),
    });
    if (!result.ok) {
      const message = result.reason === "NOT_FOUND" || result.reason === "VERSION_STALE"
        ? t("store.lineModifiedReselect")
        : result.message;
      this.onReject(opId, message, result.reason, result.conflicts);
      return false;
    }
    const { line } = result;

    const seq = this.seq! + 1;
    const lines = [...this.lines.values()].filter((l) => l.id !== line.id);
    if (!line.deleted) lines.push(line);
    try {
      await saveGuestBoard(this.boardId, { seq, lastOpId: opId, lines }, this.deduplicateLines);
    } catch (error) {
      if (this.disposed) return false;
      if (error instanceof GuestBoardMissing) {
        this.forgetRemovedBoard();
        this.storageError = error.message;
        this.status = "storage-error";
        return reject(error.message);
      }
      if (error instanceof GuestBoardChanged) {
        this.storageError = t("store.boardUpdatedElsewhere");
        this.status = "storage-error";
        return reject(t("store.boardUpdatedNotSaved"));
      }
      return reject(t("store.saveFailedCheckStorage"));
    }
    if (this.disposed) return false;
    if (line.deleted) this.guestDeleted.set(line.id, line);
    else this.guestDeleted.delete(line.id);
    this.onAck(opId, seq, line);
    return true;
  }

  private submit(sub: Submitting) {
    this.submitting.set(sub.opId, sub);
    if (this.guest) {
      this.emit();
      return this.submitGuest(sub);
    }
    this.send({ t: "op", opId: sub.opId, op: sub.op });
    this.emit();
    return true;
  }

  // ---------------- 消息处理 ----------------

  private forgetRemovedBoard() {
    this.boardDeleted = true;
    clearBoardCache(this.roomId, this.boardId);
  }

  private updateRoomBoards(state: RoomBoards) {
    const current = state.boards.find((board) => board.id === this.boardId);
    this.size = current?.size;
    this.deduplicateLines = current?.deduplicateLines ?? false;
    const ids = new Set(state.boards.map((board) => board.id));
    for (const id of this.knownBoardIds) {
      if (id !== this.boardId && !ids.has(id)) clearBoardCache(this.roomId, id);
    }
    this.knownBoardIds = ids;
    if (!ids.has(this.boardId)) this.forgetRemovedBoard();
    if (state.activeBoardId !== this.boardId) this.markReconnecting();
    this.onBoards(state);
  }

  private applyLine(line: Line, settle = false, by: string | null = null) {
    this.lastBoardEditAt = line.updatedAt;
    const prev = this.content.apply(line);
    if (this.selected?.lineId === line.id) {
      if (line.deleted) this.selected = null;
    }
    for (const fn of this.lineListeners) fn({ prev, next: line, settle, by });
    // 他人改动了我正拿着的诗句
    const p = this.pending;
    if (p?.sourceId === line.id && p.status === "edit" && line.version !== p.sourceVersion) {
      this.pending = null;
      this.onToast(t("store.heldLineModified"), "error");
    }
  }

  private handle(msg: ServerMsg) {
    switch (msg.t) {
      case "welcome": {
        this.updateRoomBoards(msg.boardState);
        if (msg.full) {
          this.content = new BoardLines(msg.lines);
        }
        this.seq = msg.seq;
        this.room = msg.room;
        this.members = msg.members;
        this.online = new Set(msg.online);
        this.me = msg.me;
        this.status = "open";
        if (this.pending?.sourceId && !this.lines.has(this.pending.sourceId)) this.pending = null;
        // 重发未确认的操作（同一 opId，服务器去重）
        for (const s of this.submitting.values()) this.send({ t: "op", opId: s.opId, op: s.op });
        const first = !this.synced;
        this.synced = true;
        this.recheck();
        this.emit();
        if (first) this.onFirstSync();
        break;
      }
      case "ops":
        for (const ev of msg.events) {
          if (this.seq !== null && ev.seq <= this.seq) continue;
          this.applyLine(ev.line, false, ev.userId);
          this.seq = ev.seq;
          // 他人修改了诗句：我的撤销记录里对应条目会在执行时校验版本
        }
        this.recheck();
        this.emit();
        break;
      case "ack":
        this.onAck(msg.opId, msg.seq, msg.line);
        break;
      case "reject":
        this.onReject(msg.opId, msg.message, msg.reason, msg.conflicts);
        break;
      case "presence":
        if (msg.p?.drag) this.presences.set(msg.userId, msg.p);
        else this.presences.delete(msg.userId);
        this.emit();
        break;
      case "online": {
        const before = this.online;
        this.online = new Set(msg.online);
        if (this.synced) {
          for (const id of this.online) {
            if (!before.has(id) && id !== this.me?.userId) this.onToast(t("store.memberJoined", { name: this.memberName(id) }));
          }
        }
        for (const id of this.presences.keys()) if (!this.online.has(id)) this.presences.delete(id);
        this.emit();
        break;
      }
      case "room":
        this.room = msg.room;
        this.emit();
        break;
      case "boards":
        this.updateRoomBoards(msg.boardState);
        this.recheck();
        this.emit();
        break;
      case "members":
        this.members = msg.members;
        this.emit();
        break;
      case "closed":
        this.status = "ended";
        this.endReason = msg.reason;
        this.emit();
        break;
      case "pong":
        break;
    }
  }

  private onAck(opId: string, seq: number, line: Line) {
    const sub = this.submitting.get(opId);
    this.submitting.delete(opId);
    const settle = this.pending?.opId === opId;
    if (settle) this.pending = null;
    if (this.seq === null || seq > this.seq) {
      this.applyLine(line, settle, this.me?.userId ?? null);
      this.seq = seq;
    }
    if (settle) haptic("success");

    if (sub) {
      const after = stateOf(line);
      if (sub.tag.kind === "normal") {
        this.undoStack.push({ lineId: line.id, text: line.text, kind: sub.op.kind, before: sub.before, after });
        if (this.undoStack.length > 100) this.undoStack.shift();
        this.redoStack = [];
      } else if (sub.tag.kind === "undo") {
        const e = sub.tag.entry;
        // 撤销后，该句的状态等于更早一条记录的 after，只是版本号变了
        const prev = [...this.undoStack].reverse().find((h) => h.lineId === e.lineId);
        if (prev) prev.after = { ...prev.after, version: line.version };
        this.redoStack.push({ ...e, before: after });
      } else {
        const e = sub.tag.entry;
        const prev = [...this.redoStack].reverse().find((h) => h.lineId === e.lineId);
        if (prev && prev.before) prev.before = { ...prev.before, version: line.version };
        this.undoStack.push({ ...e, before: this.originalBefore(e), after });
      }
    }
    this.recheck();
    this.emit();
  }

  private onReject(
    opId: string,
    message: string,
    reason: string,
    conflicts?: Array<{ x: number; y: number }>,
  ) {
    const sub = this.submitting.get(opId);
    this.submitting.delete(opId);
    const p = this.pending;
    if (p?.opId === opId) {
      if (p.sourceId && (reason === "NOT_FOUND" || reason === "VERSION_STALE" || reason === "FORBIDDEN")) {
        this.pending = null;
      } else {
        p.status = "edit";
        p.opId = undefined;
      }
    }
    if (conflicts?.length) this.flash = { cells: conflicts, until: performance.now() + 1200 };
    this.shakeAt = performance.now();
    haptic("error");
    if (sub?.tag.kind === "undo" || sub?.tag.kind === "redo") {
      const { kind, entry } = sub.tag;
      const stack = kind === "undo" ? this.undoStack : this.redoStack;
      const duplicate = reason === "DUPLICATE_TEXT";
      if (this.guest || duplicate) stack.push(entry);
      const action = kind === "undo" ? t("store.undoAction") : t("store.redoAction");
      this.onToast(t("store.cannotUndoRedo", { action, message }), "error", duplicate && stack.length > 1 ? {
        label: t("store.skipHistory"),
        run: () => {
          if (this.disposed || stack.at(-1) !== entry) return;
          stack.pop();
          this.emit();
        },
      } : undefined);
    } else {
      this.onToast(message, "error");
    }
    this.recheck();
    this.emit();
  }

  // ---------------- 待定诗句 ----------------

  canEditLine(line: Line) {
    if (this.readOnly) return false;
    if (this.guest) return this.connected;
    if (!this.me || !this.room) return false;
    if (this.room.locked && this.me.role !== "owner") return false;
    return line.authorId === this.me.userId || this.me.role === "owner" || this.room.allowEditOthers;
  }

  get canPlace() {
    if (this.readOnly) return false;
    if (this.guest) return this.connected;
    return !!this.me && !!this.room && (!this.room.locked || this.me.role === "owner");
  }

  /** 重新计算待定块的冲突预览 */
  recheck() {
    const p = this.pending;
    this.pendingCheck = p ? this.content.check(p, p.sourceId, this.size, this.deduplicateLines) : null;
  }

  createPending(p: Omit<Pending, "status">) {
    if (!this.canPlace) return;
    this.pending = { ...p, status: "edit" };
    this.selected = null;
    this.recheck();
    this.emit();
  }

  /** 拿起已放置的诗句进入待定态；可同时改字或旋转 */
  pickUp(line: Line, grab: number, opts: { text?: string; rotate?: boolean } = {}) {
    if (this.pending || !this.canEditLine(line)) return false;
    const text = opts.text ?? line.text;
    const n = charsOf(text).length;
    grab = Math.max(0, Math.min(n - 1, grab));
    let geom = { o: line.o, x: line.x, y: line.y };
    if (opts.rotate) geom = rotateAround(geom, grab);
    this.pending = { text, ...geom, grab, sourceId: line.id, sourceVersion: line.version, status: "edit" };
    this.selected = null;
    this.recheck();
    haptic("light");
    this.emit();
    return true;
  }

  select(lineId: string, x: number, y: number) {
    this.selected = { lineId, x, y };
    haptic("tick");
    this.emit();
  }

  clearSelection() {
    if (!this.selected) return;
    this.selected = null;
    this.emit();
  }

  movePending(x: number, y: number, grab?: number) {
    const p = this.pending;
    if (!p || p.status !== "edit") return;
    if (p.x === x && p.y === y && (grab === undefined || grab === p.grab)) return;
    p.x = x;
    p.y = y;
    if (grab !== undefined) p.grab = grab;
    this.recheck();
    this.sendPresence();
    this.emit();
  }

  /**
   * 横/竖按钮：点另一个轴 → 以拿着的字为支点换轴；再点当前轴 → 原地反向（从右到左 / 从下到上）。
   */
  orientPending(axis: Axis) {
    const p = this.pending;
    if (!p || p.status !== "edit") return;
    const o = axisOf(p.o) === axis ? flipped(p.o) : rotated(p.o);
    Object.assign(p, reorient(p, p.grab, o));
    haptic("light");
    this.recheck();
    this.sendPresence();
    this.emit();
  }

  /** 以已有字接句时，切换对齐句中的下一个同字 */
  cycleAlign() {
    const p = this.pending;
    if (!p?.align || p.status !== "edit") return;
    const a = p.align;
    a.i = (a.i + 1) % a.indices.length;
    const idx = a.indices[a.i];
    const [dx, dy] = step(p.o);
    p.x = a.x - dx * idx;
    p.y = a.y - dy * idx;
    p.grab = idx;
    this.recheck();
    this.emit();
  }

  /** 取消待定块；若为新句子返回其文本以便放回输入框 */
  cancelPending(): string | null {
    const p = this.pending;
    if (!p || p.status !== "edit") return null;
    this.pending = null;
    this.setDragging(false);
    this.recheck();
    this.emit();
    return p.sourceId ? null : p.text;
  }

  setDragging(d: boolean) {
    if (this.dragging === d) return;
    this.dragging = d;
    this.sendPresence(true);
    this.emit();
  }

  private sendPresence(force = false) {
    if (this.guest) return;
    const p = this.pending;
    const drag = this.dragging && p ? { text: p.text, o: p.o, x: p.x, y: p.y } : null;
    const now = Date.now();
    const doSend = () => {
      this.lastPresenceSent = Date.now();
      this.presenceTimer = null;
      const cur = this.pending;
      this.send({
        t: "presence",
        p: { drag: this.dragging && cur ? { text: cur.text, o: cur.o, x: cur.x, y: cur.y } : null },
      });
    };
    if (force || !drag) {
      if (this.presenceTimer) clearTimeout(this.presenceTimer);
      doSend();
      return;
    }
    if (this.presenceTimer) return;
    const wait = Math.max(0, 150 - (now - this.lastPresenceSent));
    this.presenceTimer = setTimeout(doSend, wait);
  }

  commitPending() {
    const p = this.pending;
    if (!p || p.status !== "edit" || (this.guest && this.busy)) return;
    if (!this.connected) {
      this.onToast(t("store.reconnectingWaitPlace"), "error");
      return;
    }
    const check = this.content.check(p, p.sourceId, this.size, this.deduplicateLines);
    if (!check.ok) {
      this.flash = { cells: check.conflicts, until: performance.now() + 1200 };
      this.shakeAt = performance.now();
      haptic("error");
      this.onToast(reasonText(check.reason!), "error");
      this.emit();
      return;
    }
    let op: Op;
    let before: LineState | null = null;
    if (p.sourceId) {
      const cur = this.lines.get(p.sourceId);
      if (!cur) {
        this.pending = null;
        this.emit();
        return;
      }
      if (cur.o === p.o && cur.x === p.x && cur.y === p.y && cur.text === p.text) {
        // 放回原位：视为取消
        this.pending = null;
        this.setDragging(false);
        this.emit();
        return;
      }
      before = stateOf(cur);
      op = { kind: "move", lineId: cur.id, baseVersion: cur.version, o: p.o, x: p.x, y: p.y };
      if (p.text !== cur.text) op.text = p.text;
    } else {
      op = { kind: "place", text: p.text, o: p.o, x: p.x, y: p.y };
    }
    const opId = newOpId();
    p.status = "submit";
    p.opId = opId;
    haptic("light");
    this.setDragging(false);
    void this.submit({ opId, op, tag: { kind: "normal" }, before, text: p.text });
  }

  deleteLine(line: Line) {
    if (!this.canEditLine(line)) return false;
    if (!this.connected) {
      this.onToast(t("store.reconnectingWait"), "error");
      return false;
    }
    if (this.guest && this.busy) return false;
    const op: Op = { kind: "delete", lineId: line.id, baseVersion: line.version };
    this.selected = null;
    haptic("light");
    const opId = newOpId();
    return this.submit({ opId, op, tag: { kind: "normal" }, before: stateOf(line), text: line.text });
  }

  // ---------------- 撤销 / 重做 ----------------

  get busy() {
    if (this.guest) return this.submitting.size > 0;
    return [...this.submitting.values()].some((s) => s.tag.kind !== "normal");
  }

  undo() {
    if (!this.connected || this.busy) return;
    const e = this.undoStack.pop();
    if (!e) return;
    const cur = this.lines.get(e.lineId);
    const curVersion = cur?.version;
    // 校验：该句仍处于我上次操作后的状态
    const consistent = e.after.deleted ? !cur : cur && curVersion === e.after.version;
    if (!consistent) {
      this.onToast(t("store.cannotUndoModified"), "error");
      this.emit();
      return;
    }
    let op: Op;
    switch (e.kind) {
      case "place":
      case "restore":
        op = { kind: "delete", lineId: e.lineId, baseVersion: e.after.version };
        break;
      case "delete":
        op = { kind: "restore", lineId: e.lineId, baseVersion: e.after.version };
        break;
      case "move":
        op = { kind: "move", lineId: e.lineId, baseVersion: e.after.version, ...pos(e.before!) };
        break;
    }
    const opId = newOpId();
    void this.submit({ opId, op, tag: { kind: "undo", entry: e }, before: e.after, text: e.text });
  }

  redo() {
    if (!this.connected || this.busy) return;
    const e = this.redoStack.pop();
    if (!e) return;
    // e.before 此时表示撤销后的状态
    const base = e.before!;
    const cur = this.lines.get(e.lineId);
    const consistent = base.deleted ? !cur : cur && cur.version === base.version;
    if (!consistent) {
      this.onToast(t("store.cannotRedoModified"), "error");
      this.emit();
      return;
    }
    let op: Op;
    switch (e.kind) {
      case "place":
      case "restore":
        op = { kind: "restore", lineId: e.lineId, baseVersion: base.version };
        break;
      case "delete":
        op = { kind: "delete", lineId: e.lineId, baseVersion: base.version };
        break;
      case "move":
        op = { kind: "move", lineId: e.lineId, baseVersion: base.version, ...pos(e.after) };
        break;
    }
    const opId = newOpId();
    void this.submit({
      opId,
      op,
      tag: { kind: "redo", entry: e },
      before: base,
      text: e.text,
    });
  }

  /** 撤销记录被移入重做栈时 before 被替换为“撤销后的状态”；几何与原始 before 一致 */
  private originalBefore(e: HistoryEntry): LineState | null {
    if (e.kind === "place") return null;
    return e.before;
  }

  // ---------------- 查询 ----------------

  linesAt(x: number, y: number): Line[] {
    const cell = this.grid.get(`${x},${y}`);
    if (!cell) return [];
    return cell.ids.map((id) => this.lines.get(id)!).filter(Boolean);
  }

  memberName(userId: string) {
    return this.members.find((m) => m.userId === userId)?.username ?? t("store.departedMember");
  }

  indexInLine(line: Line, x: number, y: number) {
    return indexInLine(line, x, y);
  }

  lengthOf(text: string) {
    return charsOf(text).length;
  }
}

function pos(s: LineState) {
  return { o: s.o, x: s.x, y: s.y, text: s.text };
}

export function reasonText(r: LineReason) {
  return REASON_TEXT[r];
}
