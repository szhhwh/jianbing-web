// 房间 WebSocket 协议与共享类型。
import * as v from "valibot";
import { zhCN } from "./i18n";
import { MAX_COORDINATE, type BoardSize, type Orientation, type LineReason, type Conflict } from "./rules";

export interface Line {
  id: string;
  text: string;
  o: Orientation;
  x: number;
  y: number;
  authorId: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  deleted: boolean;
}

export type Role = "owner" | "member";

export interface Member {
  userId: string;
  username: string;
  role: Role;
  joinedAt: number;
}

export interface RoomSettings {
  id: string;
  name: string;
  ownerId: string;
  locked: boolean;
  allowEditOthers: boolean;
  inviteCode: string;
  createdAt: number;
}

export type BoardSettings = {
  name: string;
  deduplicateLines: boolean;
};

export type BoardInfo = BoardSettings & {
  id: string;
  readonly size?: BoardSize;
  lineCount: number;
  createdAt: number | null;
  savedAt: number | null;
};

export interface RoomBoards {
  boards: BoardInfo[];
  activeBoardId: string;
}

export const FIRST_ROOM_BOARD = { id: "default", name: zhCN.protocol.firstBoardName } as const;

export function sortBoards(boards: BoardInfo[]): BoardInfo[] {
  return [...boards].sort((a, b) => (b.savedAt ?? b.createdAt ?? 0) - (a.savedAt ?? a.createdAt ?? 0));
}

export type Op =
  | { kind: "place"; text: string; o: Orientation; x: number; y: number }
  /** 移动 / 旋转 / 改字（text 可选，不传表示文字不变） */
  | { kind: "move"; lineId: string; baseVersion: number; o: Orientation; x: number; y: number; text?: string }
  | { kind: "delete"; lineId: string; baseVersion: number }
  | { kind: "restore"; lineId: string; baseVersion: number };

export interface Presence {
  /** 正在拖动的待定块（null 表示没有） */
  drag: { text: string; o: Orientation; x: number; y: number } | null;
}

// ---------- 客户端 → 服务器 ----------

const int = v.pipe(v.number(), v.integer(), v.minValue(-100000), v.maxValue(100000));
const coordinate = v.pipe(v.number(), v.integer(), v.minValue(-MAX_COORDINATE), v.maxValue(MAX_COORDINATE));
const orient = v.picklist(["h", "hr", "v", "vr"]);
const idStr = v.pipe(v.string(), v.minLength(1), v.maxLength(64));

export const OpSchema = v.variant("kind", [
  v.object({ kind: v.literal("place"), text: v.pipe(v.string(), v.maxLength(200)), o: orient, x: coordinate, y: coordinate }),
  v.object({
    kind: v.literal("move"),
    lineId: idStr,
    baseVersion: int,
    o: orient,
    x: coordinate,
    y: coordinate,
    text: v.optional(v.pipe(v.string(), v.maxLength(200))),
  }),
  v.object({ kind: v.literal("delete"), lineId: idStr, baseVersion: int }),
  v.object({ kind: v.literal("restore"), lineId: idStr, baseVersion: int }),
]);

export const ClientMsgSchema = v.variant("t", [
  v.object({ t: v.literal("hello"), lastSeq: v.nullable(int) }),
  v.object({ t: v.literal("op"), opId: idStr, op: OpSchema }),
  v.object({
    t: v.literal("presence"),
    p: v.object({
      drag: v.nullable(v.object({ text: v.pipe(v.string(), v.maxLength(200)), o: orient, x: coordinate, y: coordinate })),
    }),
  }),
]);

export type ClientMsg = v.InferOutput<typeof ClientMsgSchema>;

// ---------- 服务器 → 客户端 ----------

export interface OpEvent {
  seq: number;
  userId: string;
  kind: Op["kind"];
  line: Line;
}

export type RejectReason =
  | LineReason
  | "INVALID_TEXT"
  | "NOT_FOUND"
  | "VERSION_STALE"
  | "FORBIDDEN"
  | "LOCKED"
  | "RATE_LIMIT"
  | "ROOM_FULL"
  | "BAD_STATE";

export type ServerMsg =
  | {
      /** full=true：lines 为全量，客户端替换本地；full=false：保留本地诗句，随后补发 ops */
      t: "welcome";
      full: boolean;
      seq: number;
      lines: Line[];
      room: RoomSettings;
      boardState: RoomBoards;
      members: Member[];
      online: string[];
      me: { userId: string; role: Role };
    }
  | { t: "ops"; events: OpEvent[] }
  | { t: "ack"; opId: string; seq: number; line: Line }
  | { t: "reject"; opId: string; reason: RejectReason; message: string; conflicts?: Conflict[] }
  | { t: "presence"; userId: string; p: Presence | null }
  | { t: "online"; online: string[] }
  | { t: "room"; room: RoomSettings }
  | { t: "boards"; boardState: RoomBoards }
  | { t: "members"; members: Member[] }
  | { t: "closed"; reason: "deleted" | "kicked" | "not_member" }
  | { t: "pong" };

export const REJECT_TEXT: Record<Exclude<RejectReason, LineReason>, string> = zhCN.protocol.reject;

export const LIMITS = {
  maxLinesPerBoard: 5000,
  maxBoardsPerRoom: 50,
  boardNameMax: 24,
  maxMembersPerRoom: 50,
  maxOwnedRooms: 50,
  roomNameMax: 24,
  purgeDays: 30,
};

// ---------- HTTP API 类型 ----------

export interface RoomSummary {
  id: string;
  name: string;
  ownerId: string;
  ownerName: string;
  role: Role;
  lineCount: number;
  memberCount: number;
  createdAt: number;
  lastActiveAt: number;
  deletedAt: number | null;
  purgeAt: number | null;
}

export interface Me {
  id: string;
  username: string;
}

/** 诗句提示（GET /api/poems/suggest?q=&c=） */
export interface PoemSuggestion {
  text: string;
  title: string;
  author: string;
  dynasty: string;
}
