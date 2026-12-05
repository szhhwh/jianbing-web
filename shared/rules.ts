// 摊煎饼核心规则：前端预览与服务器裁决共用同一份代码。

export type Orientation = "h" | "v";

export interface LineGeom {
  id: string;
  text: string;
  o: Orientation;
  x: number;
  y: number;
}

/** 每格最多同时属于一条横句和一条竖句（同向禁止共格）。 */
export interface Cell {
  ch: string;
  h?: string;
  v?: string;
}

export type Grid = Map<string, Cell>;

export const BOUND = 2000;
export const MIN_LEN = 2;
export const MAX_LEN = 20;

export type ConflictReason = "CHAR" | "SAME_DIR" | "END_TO_END" | "BOUNDS";
export type LineReason = ConflictReason | "NO_NEW_CELL";

export interface Conflict {
  x: number;
  y: number;
  reason: ConflictReason;
}

export interface PlacementResult {
  ok: boolean;
  /** 整句失败的首要原因（无冲突时为 null） */
  reason: LineReason | null;
  conflicts: Conflict[];
  shares: Array<{ x: number; y: number }>;
  newCells: number;
}

export const REASON_TEXT: Record<LineReason, string> = {
  CHAR: "与已有字冲突",
  SAME_DIR: "不能与同方向的诗句重叠",
  END_TO_END: "不能与同方向的诗句首尾相接",
  BOUNDS: "超出盘面范围",
  NO_NEW_CELL: "至少要占用一个新格子",
};

export const cellKey = (x: number, y: number) => `${x},${y}`;

const PUNCT_OR_SPACE = /[\s\p{P}　]/gu;
const HAN = /^\p{Script=Han}$/u;

export type NormalizeResult =
  | { ok: true; text: string; chars: string[] }
  | { ok: false; error: string };

/** 规范化一句输入：NFC、去空白与标点、只允许汉字、按码点计长度。 */
export function normalizeText(input: string): NormalizeResult {
  if (typeof input !== "string") return { ok: false, error: "输入无效" };
  const stripped = input.normalize("NFC").replace(PUNCT_OR_SPACE, "");
  const chars = Array.from(stripped);
  if (chars.length === 0) return { ok: false, error: "请输入一句诗" };
  if (!chars.every((c) => HAN.test(c))) return { ok: false, error: "只能输入汉字" };
  if (chars.length < MIN_LEN) return { ok: false, error: `至少 ${MIN_LEN} 个字` };
  if (chars.length > MAX_LEN) return { ok: false, error: `最多 ${MAX_LEN} 个字` };
  return { ok: true, text: chars.join(""), chars };
}

export function charsOf(text: string): string[] {
  return Array.from(text);
}

export function step(o: Orientation): [number, number] {
  return o === "h" ? [1, 0] : [0, 1];
}

export function cellsOf(line: Pick<LineGeom, "text" | "o" | "x" | "y">) {
  const [dx, dy] = step(line.o);
  return charsOf(line.text).map((ch, i) => ({ x: line.x + dx * i, y: line.y + dy * i, ch }));
}

export function addToGrid(grid: Grid, line: LineGeom) {
  for (const c of cellsOf(line)) {
    const k = cellKey(c.x, c.y);
    const cell = grid.get(k) ?? { ch: c.ch };
    cell[line.o] = line.id;
    grid.set(k, cell);
  }
}

export function removeFromGrid(grid: Grid, line: LineGeom) {
  for (const c of cellsOf(line)) {
    const k = cellKey(c.x, c.y);
    const cell = grid.get(k);
    if (!cell) continue;
    if (cell[line.o] === line.id) delete cell[line.o];
    if (!cell.h && !cell.v) grid.delete(k);
  }
}

export function buildGrid(lines: Iterable<LineGeom>): Grid {
  const grid: Grid = new Map();
  for (const l of lines) addToGrid(grid, l);
  return grid;
}

/** 读取某格，忽略指定句子（移动/旋转时忽略自身）。 */
function cellAt(grid: Grid, x: number, y: number, ignoreId?: string) {
  const cell = grid.get(cellKey(x, y));
  if (!cell) return null;
  const h = cell.h && cell.h !== ignoreId ? cell.h : undefined;
  const v = cell.v && cell.v !== ignoreId ? cell.v : undefined;
  if (!h && !v) return null;
  return { ch: cell.ch, h, v };
}

/**
 * 冲突检测。放置、移动、旋转、恢复都调用它。
 * - 空格：可放
 * - 同字且该格没有同方向的句子：共享交叉
 * - 异字：CHAR
 * - 同字但已有同方向句子：SAME_DIR
 * - 首字前/末字后一格有同方向句子：END_TO_END
 * - 至少占一个新格：NO_NEW_CELL
 */
export function checkPlacement(
  line: Pick<LineGeom, "text" | "o" | "x" | "y">,
  grid: Grid,
  ignoreId?: string,
): PlacementResult {
  const conflicts: Conflict[] = [];
  const shares: Array<{ x: number; y: number }> = [];
  let newCells = 0;
  const cells = cellsOf(line);

  for (const c of cells) {
    if (Math.abs(c.x) > BOUND || Math.abs(c.y) > BOUND) {
      conflicts.push({ x: c.x, y: c.y, reason: "BOUNDS" });
      continue;
    }
    const existing = cellAt(grid, c.x, c.y, ignoreId);
    if (!existing) {
      newCells++;
    } else if (existing.ch !== c.ch) {
      conflicts.push({ x: c.x, y: c.y, reason: "CHAR" });
    } else if (existing[line.o]) {
      conflicts.push({ x: c.x, y: c.y, reason: "SAME_DIR" });
    } else {
      shares.push({ x: c.x, y: c.y });
    }
  }

  const [dx, dy] = step(line.o);
  const n = cells.length;
  const ends = [
    { x: line.x - dx, y: line.y - dy },
    { x: line.x + dx * n, y: line.y + dy * n },
  ];
  for (const e of ends) {
    const existing = cellAt(grid, e.x, e.y, ignoreId);
    if (existing && existing[line.o]) conflicts.push({ x: e.x, y: e.y, reason: "END_TO_END" });
  }

  let reason: LineReason | null = null;
  if (conflicts.length > 0) {
    const order: ConflictReason[] = ["BOUNDS", "CHAR", "SAME_DIR", "END_TO_END"];
    reason = order.find((r) => conflicts.some((c) => c.reason === r)) ?? conflicts[0].reason;
  } else if (newCells === 0) {
    reason = "NO_NEW_CELL";
  }
  return { ok: reason === null, reason, conflicts, shares, newCells };
}

/** 以第 pivot 个字为支点切换横竖，返回新的首字坐标。 */
export function rotateAround(
  line: Pick<LineGeom, "o" | "x" | "y">,
  pivot: number,
): { o: Orientation; x: number; y: number } {
  const [dx, dy] = step(line.o);
  const px = line.x + dx * pivot;
  const py = line.y + dy * pivot;
  const o: Orientation = line.o === "h" ? "v" : "h";
  const [ndx, ndy] = step(o);
  return { o, x: px - ndx * pivot, y: py - ndy * pivot };
}

/** 句子占用的包围盒（格坐标，含端点）。 */
export function lineBounds(line: Pick<LineGeom, "text" | "o" | "x" | "y">) {
  const n = charsOf(line.text).length;
  const [dx, dy] = step(line.o);
  return { x0: line.x, y0: line.y, x1: line.x + dx * (n - 1), y1: line.y + dy * (n - 1) };
}
