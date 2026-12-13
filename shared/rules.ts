// 摊煎饼核心规则：前端预览与服务器裁决共用同一份代码。
import { t, zhCN } from "./i18n";

/**
 * 排布方向：h 从左到右、hr 从右到左、v 从上到下、vr 从下到上。
 * 句子的 (x, y) 始终是第一个字所在的格子。
 */
export type Orientation = "h" | "hr" | "v" | "vr";
export type Axis = "h" | "v";
export const ORIENTATIONS: readonly Orientation[] = ["h", "hr", "v", "vr"];

export interface LineGeom {
  id: string;
  text: string;
  o: Orientation;
  x: number;
  y: number;
}

/** 一格上的字，以及覆盖这一格的所有句子（同一格的字必然相同）。 */
export interface Cell {
  ch: string;
  ids: string[];
}

export type Grid = Map<string, Cell>;

export type BoardSize = Readonly<{ width: number; height: number }>;
export const MAX_BOARD_SIDE = 500;
export const MAX_COORDINATE = 2 ** 31 - 1;

export function isBoardSize(value: unknown): value is BoardSize {
  if (!value || typeof value !== "object" || !("width" in value) || !("height" in value)) return false;
  return [value.width, value.height].every((side) =>
    typeof side === "number" && Number.isInteger(side) && side >= 1 && side <= MAX_BOARD_SIDE);
}

export const MIN_LEN = 2;
export const MAX_LEN = 20;

export type ConflictReason = "CHAR" | "BOUNDS";
export type LineReason = ConflictReason | "DUPLICATE" | "DUPLICATE_TEXT" | "CONTAINED";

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

export const REASON_TEXT: Record<LineReason, string> = zhCN.rules.conflict;

export const cellKey = (x: number, y: number) => `${x},${y}`;

const PUNCT_OR_SPACE = /[\s\p{P}　]/gu;
const HAN = /^\p{Script=Han}$/u;

export function stripPoemText(input: string) {
  return input.normalize("NFC").replace(PUNCT_OR_SPACE, "");
}

export type NormalizeResult =
  | { ok: true; text: string; chars: string[] }
  | { ok: false; error: string };

/** 规范化一句输入：NFC、去空白与标点、只允许汉字、按码点计长度。 */
export function normalizeText(input: string): NormalizeResult {
  if (typeof input !== "string") return { ok: false, error: t("rules.invalidInput") };
  const stripped = stripPoemText(input);
  const chars = Array.from(stripped);
  if (chars.length === 0) return { ok: false, error: t("rules.emptyPoem") };
  if (!chars.every((c) => HAN.test(c))) return { ok: false, error: t("rules.hanOnly") };
  if (chars.length < MIN_LEN) return { ok: false, error: t("rules.minLength", { min: MIN_LEN }) };
  if (chars.length > MAX_LEN) return { ok: false, error: t("rules.maxLength", { max: MAX_LEN }) };
  return { ok: true, text: chars.join(""), chars };
}

export function charsOf(text: string): string[] {
  return Array.from(text);
}

export function axisOf(o: Orientation): Axis {
  return o === "h" || o === "hr" ? "h" : "v";
}

export function isReversed(o: Orientation): boolean {
  return o === "hr" || o === "vr";
}

/** 同一轴上反向：h ↔ hr，v ↔ vr */
export function flipped(o: Orientation): Orientation {
  return ({ h: "hr", hr: "h", v: "vr", vr: "v" } as const)[o];
}

/** 换轴并保持正/反向：h ↔ v，hr ↔ vr */
export function rotated(o: Orientation): Orientation {
  return ({ h: "v", v: "h", hr: "vr", vr: "hr" } as const)[o];
}

export function step(o: Orientation): [number, number] {
  return o === "h" ? [1, 0] : o === "hr" ? [-1, 0] : o === "v" ? [0, 1] : [0, -1];
}

export function cellsOf(line: Pick<LineGeom, "text" | "o" | "x" | "y">) {
  const [dx, dy] = step(line.o);
  return charsOf(line.text).map((ch, i) => ({ x: line.x + dx * i, y: line.y + dy * i, ch }));
}

/** 某格在句中的序号（不在句中时结果无意义） */
export function indexInLine(line: Pick<LineGeom, "o" | "x" | "y">, x: number, y: number) {
  const [dx, dy] = step(line.o);
  return (x - line.x) * dx + (y - line.y) * dy;
}

export function addToGrid(grid: Grid, line: LineGeom) {
  for (const c of cellsOf(line)) {
    const k = cellKey(c.x, c.y);
    const cell = grid.get(k);
    if (cell) {
      if (!cell.ids.includes(line.id)) cell.ids.push(line.id);
    } else grid.set(k, { ch: c.ch, ids: [line.id] });
  }
}

export function removeFromGrid(grid: Grid, line: LineGeom) {
  for (const c of cellsOf(line)) {
    const k = cellKey(c.x, c.y);
    const cell = grid.get(k);
    if (!cell) continue;
    cell.ids = cell.ids.filter((id) => id !== line.id);
    if (cell.ids.length === 0) grid.delete(k);
  }
}

export function buildGrid(lines: Iterable<LineGeom>): Grid {
  const grid: Grid = new Map();
  for (const l of lines) addToGrid(grid, l);
  return grid;
}

/** 读取某格上的句子，忽略指定句子（移动/旋转时忽略自身）。 */
function idsAt(grid: Grid, x: number, y: number, ignoreId?: string): string[] {
  const cell = grid.get(cellKey(x, y));
  if (!cell) return [];
  return ignoreId ? cell.ids.filter((id) => id !== ignoreId) : cell.ids;
}

/**
 * 冲突检测。放置、移动、旋转、恢复都调用它。
 * - 空格：可放
 * - 同字：共用（无论方向，可以与多句、在多处重合）
 * - 异字：CHAR
 * - 超出盘面：BOUNDS
 * - 占用的格子与某一句完全相同：DUPLICATE
 * - 整句落在某一句之内（每一格都被同一句覆盖）：CONTAINED
 *   （每一格分别被不同的句子覆盖则可以）
 */
export function checkPlacement(
  line: Pick<LineGeom, "text" | "o" | "x" | "y">,
  grid: Grid,
  ignoreId?: string,
  size?: BoardSize,
): PlacementResult {
  const conflicts: Conflict[] = [];
  const shares: Array<{ x: number; y: number }> = [];
  let newCells = 0;
  const cells = cellsOf(line);
  /** 覆盖了本句每一格的句子 */
  let covering: string[] | null = null;

  for (const c of cells) {
    if (size ? c.x < 0 || c.y < 0 || c.x >= size.width || c.y >= size.height
      : Math.abs(c.x) > MAX_COORDINATE || Math.abs(c.y) > MAX_COORDINATE) {
      conflicts.push({ x: c.x, y: c.y, reason: "BOUNDS" });
      covering = [];
      continue;
    }
    const ids = idsAt(grid, c.x, c.y, ignoreId);
    if (ids.length === 0) {
      newCells++;
      covering = [];
    } else {
      if (grid.get(cellKey(c.x, c.y))!.ch !== c.ch) conflicts.push({ x: c.x, y: c.y, reason: "CHAR" });
      else shares.push({ x: c.x, y: c.y });
      covering = covering === null ? [...ids] : covering.filter((id) => ids.includes(id));
    }
  }

  let reason: LineReason | null = null;
  if (conflicts.length > 0) {
    reason = conflicts.some((c) => c.reason === "BOUNDS") ? "BOUNDS" : "CHAR";
  } else if (covering && covering.length > 0 && cells.length > 0) {
    // 有一句覆盖了本句的全部格子（必与本句共线）：本句被它包含。
    // 若它在两端之外都没有延伸，则两句占用的格子完全相同
    const [dx, dy] = step(line.o);
    const first = cells[0];
    const last = cells[cells.length - 1];
    const before = idsAt(grid, first.x - dx, first.y - dy, ignoreId);
    const after = idsAt(grid, last.x + dx, last.y + dy, ignoreId);
    reason = covering.some((id) => !before.includes(id) && !after.includes(id)) ? "DUPLICATE" : "CONTAINED";
  }
  return { ok: reason === null, reason, conflicts, shares, newCells };
}

/** 以第 pivot 个字为支点改变方向（换轴或反向），返回新的首字坐标。 */
export function reorient(
  line: Pick<LineGeom, "o" | "x" | "y">,
  pivot: number,
  o: Orientation,
): { o: Orientation; x: number; y: number } {
  const [dx, dy] = step(line.o);
  const px = line.x + dx * pivot;
  const py = line.y + dy * pivot;
  const [ndx, ndy] = step(o);
  return { o, x: px - ndx * pivot, y: py - ndy * pivot };
}

/** 以第 pivot 个字为支点切换横竖（保持正/反向）。 */
export function rotateAround(line: Pick<LineGeom, "o" | "x" | "y">, pivot: number) {
  return reorient(line, pivot, rotated(line.o));
}

/** 句子占用的包围盒（格坐标，含端点，x0 ≤ x1、y0 ≤ y1）。 */
export function lineBounds(line: Pick<LineGeom, "text" | "o" | "x" | "y">) {
  const n = charsOf(line.text).length;
  const [dx, dy] = step(line.o);
  const ex = line.x + dx * (n - 1);
  const ey = line.y + dy * (n - 1);
  return { x0: Math.min(line.x, ex), y0: Math.min(line.y, ey), x1: Math.max(line.x, ex), y1: Math.max(line.y, ey) };
}
