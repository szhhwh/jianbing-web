import { t } from "./i18n";
import { LIMITS, REJECT_TEXT, type Line, type Op, type RejectReason } from "./protocol";
import { checkPlacement, normalizeText, REASON_TEXT, type BoardSize, type Conflict, type Grid, type LineReason } from "./rules";

type Failure = { ok: false; reason: RejectReason; message: string; conflicts?: Conflict[] };
type Result = { ok: true; line: Line } | Failure;

type BoardState = {
  size?: BoardSize;
  lines: ReadonlyMap<string, Line>;
  grid: Grid;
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
  const { lines, grid, now } = board;
  if (op.kind === "place") {
    const norm = normalizeText(op.text);
    if (!norm.ok) return rejectLineOp("INVALID_TEXT", norm.error);
    if (lines.size >= LIMITS.maxLinesPerBoard) return rejectLineOp("ROOM_FULL");
    const geom = { text: norm.text, o: op.o, x: op.x, y: op.y };
    const check = checkPlacement(geom, grid, undefined, board.size);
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
  const check = checkPlacement(line, grid, restoring ? undefined : line.id, board.size);
  return check.ok ? { ok: true, line } : rejectLineOp(check.reason!, undefined, check.conflicts);
}
