import { t } from "./i18n";
import { LIMITS, REJECT_TEXT, type Line, type Op, type RejectReason } from "./protocol";
import {
  addToGrid, checkPlacement, normalizeText, removeFromGrid, REASON_TEXT,
  type BoardSize, type Conflict, type Grid, type LineGeom, type LineReason, type PlacementResult,
} from "./rules";

type Failure = { ok: false; reason: RejectReason; message: string; conflicts?: Conflict[] };
type Result = { ok: true; line: Line } | Failure;

export class BoardLines {
  readonly lines = new Map<string, Line>();
  readonly grid: Grid = new Map();
  private counts = new Map<string, number>();

  constructor(lines: Iterable<Line> = []) {
    for (const line of lines) this.apply(line);
  }

  apply(line: Line) {
    const prev = this.lines.get(line.id);
    if (prev) {
      removeFromGrid(this.grid, prev);
      const remaining = this.count(prev.text) - 1;
      if (remaining > 0) this.counts.set(prev.text, remaining);
      else this.counts.delete(prev.text);
    }
    if (line.deleted) {
      this.lines.delete(line.id);
    } else {
      this.lines.set(line.id, line);
      addToGrid(this.grid, line);
      this.counts.set(line.text, this.count(line.text) + 1);
    }
    return prev;
  }

  count(text: string, excludeId?: string) {
    const count = this.counts.get(text) ?? 0;
    return excludeId && this.lines.get(excludeId)?.text === text ? count - 1 : count;
  }

  check(line: Omit<LineGeom, "id">, sourceId: string | undefined, size: BoardSize | undefined, deduplicate: boolean): PlacementResult {
    const result = checkPlacement(line, this.grid, sourceId, size);
    if (deduplicate && (!sourceId || this.lines.get(sourceId)?.text !== line.text) && this.count(line.text)) {
      return { ...result, ok: false, reason: "DUPLICATE_TEXT" };
    }
    return result;
  }
}

type BoardState = {
  size?: BoardSize;
  deduplicateLines: boolean;
  content: BoardLines;
  findDeletedLine: (id: string) => Line | undefined;
  canEdit?: (line: Line) => boolean;
  newLineId: () => string;
  userId: string;
  now: number;
};

export function rejectLineOp(reason: RejectReason, detail?: string, conflicts?: Conflict[]): Failure {
  const message = detail ?? (reason in REASON_TEXT
    ? REASON_TEXT[reason as LineReason]
    : REJECT_TEXT[reason as Exclude<RejectReason, LineReason>]);
  return { ok: false, reason, message, conflicts };
}

export function evaluateLineOp(op: Op, board: BoardState): Result {
  const { content, now } = board;
  const { lines } = content;
  if (op.kind === "place") {
    const norm = normalizeText(op.text);
    if (!norm.ok) return rejectLineOp("INVALID_TEXT", norm.error);
    if (lines.size >= LIMITS.maxLinesPerBoard) return rejectLineOp("ROOM_FULL");
    const geom = { text: norm.text, o: op.o, x: op.x, y: op.y };
    const check = content.check(geom, undefined, board.size, board.deduplicateLines);
    if (!check.ok) return rejectLineOp(check.reason!, undefined, check.conflicts);
    return {
      ok: true,
      line: { ...geom, id: board.newLineId(), authorId: board.userId, version: 1, createdAt: now, updatedAt: now, deleted: false },
    };
  }

  const restoring = op.kind === "restore";
  if (restoring && lines.has(op.lineId)) return rejectLineOp("BAD_STATE", t("worker.lineNotDeleted"));
  const current = restoring ? board.findDeletedLine(op.lineId) : lines.get(op.lineId);
  if (!current) return rejectLineOp("NOT_FOUND");
  if (board.canEdit && !board.canEdit(current)) return rejectLineOp("FORBIDDEN");
  if (current.version !== op.baseVersion) return rejectLineOp("VERSION_STALE");
  const line = { ...current, version: current.version + 1, updatedAt: now, deleted: op.kind === "delete" };
  if (line.deleted) return { ok: true, line };

  if (op.kind === "move") {
    const { o, x, y } = op;
    let text = current.text;
    if (op.text !== undefined) {
      const norm = normalizeText(op.text);
      if (!norm.ok) return rejectLineOp("INVALID_TEXT", norm.error);
      text = norm.text;
    }
    if (current.o === o && current.x === x && current.y === y && current.text === text) {
      return rejectLineOp("BAD_STATE", t("worker.lineUnchanged"));
    }
    Object.assign(line, { o, x, y, text });
  } else if (lines.size >= LIMITS.maxLinesPerBoard) {
    return rejectLineOp("ROOM_FULL");
  }
  const check = content.check(line, restoring ? undefined : line.id, board.size, board.deduplicateLines);
  return check.ok ? { ok: true, line } : rejectLineOp(check.reason!, undefined, check.conflicts);
}
