// 无限画布盘面：Canvas 渲染 + 相机 + 手势状态机 + 动效。
import { axisOf, cellKey, cellsOf, isReversed, charsOf, lineBounds, step, type Orientation } from "../../shared/rules";
import type { Line } from "../../shared/protocol";
import type { LineEvent, Pending, RoomStore } from "../room/store";
import { clamp01, ease, haptic, reducedMotion } from "../ui/motion";
import { BoardTiles, intersects, OVERVIEW_INK, TILE_SIZE, tileKey, type Bounds, type IndexedLine } from "./BoardTiles";

export const CELL = 44;
const LONG_PRESS_MS = 450;
const RING_DELAY = 140;
const MOVE_TOL = 9;
const MIN_Z = 0.2;
const MAX_Z = 3;
const GLYPH_SIZE = 14;
const DENSE_GLYPH_SIZE = 20;
const DENSE_CELL_COUNT = 1000;
const CAMERA_QUIET_MS = 120;
const OVERVIEW_MAX_DPR = 1.5;
const FONT = '"Kaiti SC","STKaiti","KaiTi","BiauKai","TW-Kai","Noto Serif SC","Source Han Serif SC","Songti SC",serif';
const M = reducedMotion ? 0 : 1; // 动效时长系数

const DUR = {
  appear: 320 * M,
  stagger: 45 * M,
  settle: 420 * M,
  move: 460 * M,
  ghost: 320 * M,
  ripple: 700 * M,
  cellRipple: 600 * M,
  label: 2000 * M,
  cam: 420 * M,
  born: 300 * M,
  shake: 460 * M,
};

const COLORS = {
  paper: "#f4eee2",
  grid: "rgba(120, 96, 70, 0.09)",
  ink: "#2b2622",
  accent: "181, 65, 44",
  mine: "rgba(181, 65, 44, 0.11)",
  mineEdge: "rgba(181, 65, 44, 0.32)",
  share: "rgba(181, 65, 44, 0.55)",
  conflict: "rgba(214, 60, 45, 0.30)",
  conflictInk: "#8b1a10",
  conflictEdge: "#c0392b",
  tile: "#fffdf7",
  shareTile: "#e3efe4",
};

export interface CellInfo {
  x: number;
  y: number;
  lines: Line[];
  ch: string | null;
  sx: number;
  sy: number;
}

export interface BoardCallbacks {
  onTap(info: CellInfo): void;
  onLongPress(info: CellInfo): void;
  onFrame(): void;
  onMessage(msg: string): void;
}

type Mode = "idle" | "maybe" | "held" | "pan" | "pinch" | "drag" | "done";
type Cam = { x: number; y: number; z: number };
type Geom = { text: string; o: Orientation; x: number; y: number };

interface LineAnim {
  kind: "appear" | "settle" | "move";
  start: number;
  from?: Array<{ x: number; y: number }>;
  fromBounds?: Bounds;
}

function hashHue(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 每个字的格心（世界坐标） */
function charCenters(g: Geom) {
  return cellsOf(g).map((c) => ({ x: (c.x + 0.5) * CELL, y: (c.y + 0.5) * CELL }));
}

export class Board {
  cam: Cam = { x: CELL / 2, y: CELL / 2, z: 1 };
  w = 0;
  h = 0;
  /** 屏幕上被顶栏、底栏遮挡的高度 */
  insets = { top: 56, bottom: 72 };

  private dpr = 1;
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  private lastFrame = performance.now();
  private tiles = new BoardTiles();
  private lastCam = { ...this.cam };
  private cameraQuietAt = 0;
  private detailTimer: ReturnType<typeof setTimeout> | undefined;

  // 手势
  private pointers = new Map<number, { x: number; y: number }>();
  private mode: Mode = "idle";
  private start = { x: 0, y: 0 };
  private downAt = 0;
  private last = { x: 0, y: 0 };
  private panSamples: Array<{ x: number; y: number; t: number }> = [];
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private held: { x: number; y: number } | null = null;
  private pinch: { dist: number; mx: number; my: number; cam: Cam } | null = null;
  private dragOffset = { x: 0, y: 0 };
  private dragFinger = { x: 0, y: 0 };
  private autoPan = { vx: 0, vy: 0 };
  private autoRaf = 0;

  // 相机动画
  private camAnim: { from: Cam; to: Cam; start: number; dur: number } | null = null;
  private fling: { vx: number; vy: number } | null = null;
  private camSaveTimer: ReturnType<typeof setTimeout> | null = null;

  // 动效
  private anims = new Map<string, LineAnim>();
  private ghosts: Array<{ line: Line; start: number }> = [];
  private ripples: Array<{ g: Geom; start: number }> = [];
  private cellRipples: Array<{ x: number; y: number; start: number }> = [];
  private labels: Array<{ text: string; g: Geom; start: number; color: string }> = [];
  private pv: {
    ref: Pending | null;
    tiles: Array<{ x: number; y: number }>;
    born: number;
    picked: boolean;
    lift: number;
    lastCell: string;
  } = { ref: null, tiles: [], born: 0, picked: false, lift: 0, lastCell: "" };
  private presVis = new Map<string, { x: number; y: number; key: string }>();

  private ro: ResizeObserver;
  private unsubs: Array<() => void> = [];

  constructor(
    private canvas: HTMLCanvasElement,
    private store: RoomStore,
    private cb: BoardCallbacks,
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.loadCam();
    this.resize();
    this.unsubs.push(store.subscribe(() => this.requestRender()));
    this.unsubs.push(store.onLine((e) => this.onLineEvent(e)));

    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerup", this.onUp);
    canvas.addEventListener("pointercancel", this.onCancel);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("contextmenu", this.onContext);
  }

  destroy() {
    this.ro.disconnect();
    this.unsubs.forEach((u) => u());
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.autoRaf);
    clearTimeout(this.detailTimer);
    if (this.camSaveTimer) {
      clearTimeout(this.camSaveTimer);
      this.saveCam();
    }
    this.clearHold();
    this.canvas.removeEventListener("pointerdown", this.onDown);
    this.canvas.removeEventListener("pointermove", this.onMove);
    this.canvas.removeEventListener("pointerup", this.onUp);
    this.canvas.removeEventListener("pointercancel", this.onCancel);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("contextmenu", this.onContext);
  }

  private onContext = (e: Event) => e.preventDefault();

  // ---------------- 诗句变化 → 动画 ----------------

  private onLineEvent({ prev, next, settle, by }: LineEvent) {
    const replaced = this.syncTiles();
    const fromBounds = replaced && prev ? lineBounds(prev) : this.tiles.get(next.id)?.bounds;
    if (!replaced) this.tiles.update(next);
    const now = performance.now();
    const me = this.store.me?.userId;
    const other = by && by !== me;
    if (next.deleted) {
      this.anims.delete(next.id);
      if (prev) this.ghosts.push({ line: prev, start: now });
    } else if (!prev) {
      this.anims.set(next.id, { kind: settle ? "settle" : "appear", start: now });
      this.ripples.push({ g: next, start: now + (settle ? 0 : 200) });
    } else if (settle) {
      this.anims.set(next.id, { kind: "settle", start: now });
      this.ripples.push({ g: next, start: now });
    } else {
      this.anims.set(next.id, { kind: "move", start: now, from: charCenters(prev), fromBounds });
    }
    if (!next.deleted) {
      // 新形成的交叉
      for (const c of this.tiles.get(next.id)!.cells) {
        const cell = this.store.grid.get(c.key);
        if (cell && cell.ids.length > 1) this.cellRipples.push({ x: c.x, y: c.y, start: now + (settle ? 80 : 300) });
      }
    }
    if (other && by) {
      this.labels.push({
        text: `${this.store.memberName(by)}${next.deleted ? " 删除了" : ""}`,
        g: next.deleted && prev ? prev : next,
        start: now,
        color: `hsl(${hashHue(by)}, 42%, 36%)`,
      });
    }
    this.requestRender();
  }

  // ---------------- 相机 ----------------

  private get camKey() {
    return `jb:cam:${this.store.storageId}`;
  }

  private loadCam() {
    try {
      const c = JSON.parse(localStorage.getItem(this.camKey) ?? "null");
      if (c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z)) this.cam = c;
    } catch {
      // ignore
    }
  }

  get hasSavedCam() {
    try {
      return localStorage.getItem(this.camKey) !== null;
    } catch {
      return false;
    }
  }

  private camChanged() {
    this.requestRender();
    if (this.camSaveTimer) return;
    this.camSaveTimer = setTimeout(() => {
      this.camSaveTimer = null;
      this.saveCam();
    }, 500);
  }

  private saveCam() {
    if (this.store.boardDeleted) return;
    try {
      localStorage.setItem(this.camKey, JSON.stringify(this.cam));
    } catch {
      // ignore
    }
  }

  private stopCamMotion() {
    this.camAnim = null;
    this.fling = null;
  }

  animateCam(to: Cam, dur = DUR.cam) {
    this.fling = null;
    if (dur <= 0) {
      this.cam = { ...to };
      this.camChanged();
      return;
    }
    this.camAnim = { from: { ...this.cam }, to, start: performance.now(), dur };
    this.requestRender();
  }

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.w = r.width;
    this.h = r.height;
    this.render();
  }

  toScreen(wx: number, wy: number) {
    return { x: (wx - this.cam.x) * this.cam.z + this.w / 2, y: (wy - this.cam.y) * this.cam.z + this.h / 2 };
  }

  toWorld(sx: number, sy: number, cam: Cam = this.cam) {
    return { x: (sx - this.w / 2) / cam.z + cam.x, y: (sy - this.h / 2) / cam.z + cam.y };
  }

  cellAt(sx: number, sy: number) {
    const p = this.toWorld(sx, sy);
    return { x: Math.floor(p.x / CELL), y: Math.floor(p.y / CELL) };
  }

  /** 可视区域中心所在的格子（扣除顶栏底栏） */
  centerCell() {
    const sy = this.insets.top + (this.h - this.insets.top - this.insets.bottom) / 2;
    return this.cellAt(this.w / 2, sy);
  }

  /** 把某格移动到屏幕上方（用于就地输入时避开键盘） */
  focusCell(x: number, y: number, fraction = 0.3) {
    const targetSy = this.insets.top + (this.h - this.insets.top) * fraction;
    const z = this.cam.z;
    this.animateCam({ x: (x + 0.5) * CELL, y: (y + 0.5) * CELL - (targetSy - this.h / 2) / z, z });
  }

  private zoomedCam(base: Cam, f: number, sx: number, sy: number): Cam {
    const z = Math.min(MAX_Z, Math.max(MIN_Z, base.z * f));
    const wp = this.toWorld(sx, sy, base);
    return { x: wp.x - (sx - this.w / 2) / z, y: wp.y - (sy - this.h / 2) / z, z };
  }

  zoomBy(f: number, sx = this.w / 2, sy = this.h / 2, animate = false) {
    const base = this.camAnim ? this.camAnim.to : this.cam;
    const to = this.zoomedCam(base, f, sx, sy);
    if (animate) this.animateCam(to, 260 * M);
    else {
      this.stopCamMotion();
      this.cam = to;
      this.camChanged();
    }
  }

  fitAll() {
    const lines = [...this.store.lines.values()];
    const usableH = Math.max(100, this.h - this.insets.top - this.insets.bottom);
    let to: Cam;
    if (lines.length === 0) {
      to = { x: CELL / 2, y: CELL / 2, z: 1 };
    } else {
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      for (const l of lines) {
        const b = lineBounds(l);
        x0 = Math.min(x0, b.x0);
        y0 = Math.min(y0, b.y0);
        x1 = Math.max(x1, b.x1 + 1);
        y1 = Math.max(y1, b.y1 + 1);
      }
      const bw = (x1 - x0 + 2) * CELL;
      const bh = (y1 - y0 + 2) * CELL;
      const z = Math.min(1.4, Math.max(MIN_Z, Math.min(this.w / bw, usableH / bh)));
      to = { x: ((x0 + x1) / 2) * CELL, y: ((y0 + y1) / 2) * CELL, z };
    }
    // 补偿顶栏/底栏的不对称遮挡
    to.y -= (this.insets.top - this.insets.bottom) / 2 / to.z;
    this.animateCam(to);
  }

  /** 任意诗句几何在屏幕上的包围盒 */
  rectOf(g: Geom) {
    const b = lineBounds(g);
    const a = this.toScreen(b.x0 * CELL, b.y0 * CELL);
    const c = this.toScreen((b.x1 + 1) * CELL, (b.y1 + 1) * CELL);
    return { left: a.x, top: a.y, right: c.x, bottom: c.y };
  }

  pendingRect() {
    const p = this.store.pending;
    return p ? this.rectOf(p) : null;
  }

  ensurePendingVisible() {
    const r = this.pendingRect();
    if (!r) return;
    const pad = 32;
    let dx = 0,
      dy = 0;
    if (r.left < pad) dx = r.left - pad;
    else if (r.right > this.w - pad) dx = r.right - (this.w - pad);
    if (r.top < this.insets.top + pad) dy = r.top - this.insets.top - pad;
    else if (r.bottom > this.h - this.insets.bottom - pad - 60) dy = r.bottom - (this.h - this.insets.bottom - pad - 60);
    if (dx || dy) this.animateCam({ x: this.cam.x + dx / this.cam.z, y: this.cam.y + dy / this.cam.z, z: this.cam.z });
  }

  // ---------------- 手势 ----------------

  private clearHold() {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  private local(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private pendingIndexAt(sx: number, sy: number): number {
    const p = this.store.pending;
    if (!p || p.status !== "edit") return -1;
    const c = this.cellAt(sx, sy);
    return cellsOf(p).findIndex((k) => k.x === c.x && k.y === c.y);
  }

  private infoAt(sx: number, sy: number, cell = this.cellAt(sx, sy)): CellInfo {
    const c = this.store.grid.get(`${cell.x},${cell.y}`);
    return { x: cell.x, y: cell.y, lines: this.store.linesAt(cell.x, cell.y), ch: c?.ch ?? null, sx, sy };
  }

  private onDown = (e: PointerEvent) => {
    // 防止触摸结束后的模拟鼠标事件把焦点从长按打开的输入框移走。
    if (e.pointerType === "touch") e.preventDefault();
    const pt = this.local(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, pt);
    this.stopCamMotion();

    if (this.pointers.size === 2) {
      this.clearHold();
      if (this.mode === "drag") this.endDrag();
      this.held = null;
      const [a, b] = [...this.pointers.values()];
      this.pinch = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        mx: (a.x + b.x) / 2,
        my: (a.y + b.y) / 2,
        cam: { ...this.cam },
      };
      this.mode = "pinch";
      return;
    }
    if (this.pointers.size > 2) return;

    this.start = pt;
    this.last = pt;
    this.downAt = performance.now();
    this.panSamples = [{ ...pt, t: this.downAt }];
    const idx = this.pendingIndexAt(pt.x, pt.y);
    if (idx >= 0) {
      this.beginDrag(pt, idx);
      return;
    }
    this.mode = "maybe";
    this.requestRender();
    this.holdTimer = setTimeout(() => {
      if (this.mode !== "maybe") return;
      this.mode = "held";
      this.held = this.cellAt(this.start.x, this.start.y);
      haptic("hold");
      this.requestRender();
    }, LONG_PRESS_MS);
  };

  private beginDrag(pt: { x: number; y: number }, grab: number) {
    const p = this.store.pending!;
    const anchor = this.toScreen(p.x * CELL, p.y * CELL);
    this.dragOffset = { x: pt.x - anchor.x, y: pt.y - anchor.y };
    this.dragFinger = pt;
    this.store.movePending(p.x, p.y, grab);
    this.store.setDragging(true);
    this.mode = "drag";
  }

  private endDrag() {
    this.autoPan = { vx: 0, vy: 0 };
    cancelAnimationFrame(this.autoRaf);
    this.autoRaf = 0;
    this.store.setDragging(false);
  }

  private updateDragTarget() {
    const p = this.store.pending;
    if (!p) return;
    const w = this.toWorld(this.dragFinger.x - this.dragOffset.x, this.dragFinger.y - this.dragOffset.y);
    this.store.movePending(Math.round(w.x / CELL), Math.round(w.y / CELL));
  }

  private updateAutoPan() {
    const { x, y } = this.dragFinger;
    const edge = 44;
    const speed = (d: number) => Math.min(1, Math.max(0, (edge - d) / edge)) * 12;
    let vx = 0,
      vy = 0;
    if (x < edge) vx = -speed(x);
    else if (x > this.w - edge) vx = speed(this.w - x);
    const top = this.insets.top + edge * 0.5;
    const bottom = this.h - this.insets.bottom - edge * 0.5;
    if (y < top) vy = -speed(y - this.insets.top + edge);
    else if (y > bottom) vy = speed(this.h - this.insets.bottom - y + edge);
    this.autoPan = { vx, vy };
    if ((vx || vy) && !this.autoRaf) {
      const tick = () => {
        if (this.mode !== "drag" || (!this.autoPan.vx && !this.autoPan.vy)) {
          this.autoRaf = 0;
          return;
        }
        this.cam.x += this.autoPan.vx / this.cam.z;
        this.cam.y += this.autoPan.vy / this.cam.z;
        this.camChanged();
        this.updateDragTarget();
        this.autoRaf = requestAnimationFrame(tick);
      };
      this.autoRaf = requestAnimationFrame(tick);
    }
  }

  private onMove = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    const pt = this.local(e);
    this.pointers.set(e.pointerId, pt);

    switch (this.mode) {
      case "pinch": {
        if (this.pointers.size < 2 || !this.pinch) return;
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const c0 = this.pinch.cam;
        const z = Math.min(MAX_Z, Math.max(MIN_Z, (c0.z * dist) / this.pinch.dist));
        const wp = this.toWorld(this.pinch.mx, this.pinch.my, c0);
        this.cam = { x: wp.x - (mx - this.w / 2) / z, y: wp.y - (my - this.h / 2) / z, z };
        this.camChanged();
        return;
      }
      case "maybe":
        if (Math.hypot(pt.x - this.start.x, pt.y - this.start.y) > MOVE_TOL) {
          this.clearHold();
          this.mode = "pan";
          this.last = this.start;
          this.onMove(e);
        }
        return;
      case "held": {
        const dx = pt.x - this.start.x;
        const dy = pt.y - this.start.y;
        if (Math.hypot(dx, dy) <= MOVE_TOL) return;
        const cell = this.held!;
        this.held = null;
        const lines = this.store.linesAt(cell.x, cell.y);
        if (lines.length === 0) {
          this.mode = "pan";
          this.last = pt;
          this.requestRender();
          return;
        }
        const line =
          lines.length === 1 ? lines[0] : (lines.find((l) => axisOf(l.o) === (Math.abs(dx) > Math.abs(dy) ? "h" : "v")) ?? lines[0]);
        if (this.store.pending) {
          this.cb.onMessage("请先放置或取消当前的诗句");
          this.mode = "done";
          return;
        }
        if (!this.store.canEditLine(line)) {
          this.cb.onMessage("你没有权限移动这句诗");
          this.mode = "done";
          return;
        }
        const idx = this.store.indexInLine(line, cell.x, cell.y);
        this.store.pickUp(line, idx);
        this.beginDrag(this.start, idx);
        this.dragFinger = pt;
        this.updateDragTarget();
        return;
      }
      case "pan": {
        this.cam.x -= (pt.x - this.last.x) / this.cam.z;
        this.cam.y -= (pt.y - this.last.y) / this.cam.z;
        this.last = pt;
        const t = performance.now();
        this.panSamples.push({ ...pt, t });
        while (this.panSamples.length > 2 && t - this.panSamples[0].t > 90) this.panSamples.shift();
        this.camChanged();
        return;
      }
      case "drag":
        this.dragFinger = pt;
        this.updateDragTarget();
        this.updateAutoPan();
        return;
    }
  };

  private onUp = (e: PointerEvent) => this.release(e, false);
  private onCancel = (e: PointerEvent) => this.release(e, true);

  private release(e: PointerEvent, cancelled: boolean) {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    this.clearHold();
    if (this.mode === "pinch") {
      this.mode = this.pointers.size === 0 ? "idle" : "done";
      return;
    }
    if (this.pointers.size > 0) return;
    const mode = this.mode;
    this.mode = "idle";
    this.requestRender();
    if (cancelled) {
      if (mode === "drag") this.endDrag();
      this.held = null;
      return;
    }
    if (mode === "maybe") {
      this.cb.onTap(this.infoAt(this.start.x, this.start.y));
    } else if (mode === "held" && this.held) {
      const cell = this.held;
      this.held = null;
      this.cb.onLongPress(this.infoAt(this.start.x, this.start.y, cell));
    } else if (mode === "drag") {
      this.endDrag();
    } else if (mode === "pan") {
      this.startFling();
    }
  }

  private startFling() {
    if (M === 0 || this.panSamples.length < 2) return;
    const a = this.panSamples[0];
    const b = this.panSamples[this.panSamples.length - 1];
    const dt = b.t - a.t;
    if (dt <= 0 || performance.now() - b.t > 60) return;
    let vx = (b.x - a.x) / dt;
    let vy = (b.y - a.y) / dt;
    const speed = Math.hypot(vx, vy);
    if (speed < 0.25) return;
    const cap = 3.2;
    if (speed > cap) {
      vx = (vx / speed) * cap;
      vy = (vy / speed) * cap;
    }
    this.fling = { vx, vy };
    this.lastFrame = performance.now();
    this.requestRender();
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.stopCamMotion();
    const pt = { x: e.offsetX, y: e.offsetY };
    if (e.ctrlKey || Math.abs(e.deltaY) > Math.abs(e.deltaX) * 2) {
      this.zoomBy(Math.exp(-e.deltaY * 0.0025), pt.x, pt.y);
    } else {
      this.cam.x += e.deltaX / this.cam.z;
      this.cam.y += e.deltaY / this.cam.z;
      this.camChanged();
    }
  };

  // ---------------- 渲染 ----------------

  private syncTiles() {
    if (!this.tiles.sync(this.store.lines)) return false;
    this.anims.clear();
    this.ghosts = [];
    this.ripples = [];
    this.cellRipples = [];
    this.labels = [];
    return true;
  }

  requestRender() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.render();
    });
  }

  private stepCamera(now: number, dt: number): boolean {
    if (this.camAnim) {
      const a = this.camAnim;
      const t = clamp01((now - a.start) / a.dur);
      const k = ease.outCubic(t);
      const z = Math.exp(lerp(Math.log(a.from.z), Math.log(a.to.z), k));
      // 以屏幕中心的世界点做插值，缩放时保持视觉稳定
      this.cam = { x: lerp(a.from.x, a.to.x, k), y: lerp(a.from.y, a.to.y, k), z };
      if (t >= 1) this.camAnim = null;
      this.camChanged();
      return true;
    }
    if (this.fling) {
      const f = this.fling;
      this.cam.x -= (f.vx * dt) / this.cam.z;
      this.cam.y -= (f.vy * dt) / this.cam.z;
      const decay = Math.exp(-dt / 320);
      f.vx *= decay;
      f.vy *= decay;
      if (Math.hypot(f.vx, f.vy) < 0.02) this.fling = null;
      this.camChanged();
      return true;
    }
    return false;
  }

  private render() {
    this.syncTiles();
    const now = performance.now();
    const dt = Math.min(64, now - this.lastFrame);
    this.lastFrame = now;
    let animating = this.stepCamera(now, dt);

    const { ctx, cam, store } = this;
    const z = cam.z;
    const s = CELL * z;
    if (cam.x !== this.lastCam.x || cam.y !== this.lastCam.y || z !== this.lastCam.z) {
      this.lastCam = { ...cam };
      this.cameraQuietAt = now + CAMERA_QUIET_MS;
    }
    const tl = this.toWorld(0, 0);
    const br = this.toWorld(this.w, this.h);
    const cx0 = Math.floor(tl.x / CELL) - 1;
    const cy0 = Math.floor(tl.y / CELL) - 1;
    const cx1 = Math.ceil(br.x / CELL) + 1;
    const cy1 = Math.ceil(br.y / CELL) + 1;
    const bounds = { x0: cx0, y0: cy0, x1: cx1, y1: cy1 };
    const tiles = this.tiles.query(bounds);
    const movingOverview = s >= GLYPH_SIZE && s <= DENSE_GLYPH_SIZE && now < this.cameraQuietAt &&
      this.tiles.hasDenseView(tiles, bounds, DENSE_CELL_COUNT);
    const overview = s < GLYPH_SIZE || movingOverview;
    // 小方块概览用较低的像素密度，停下后汉字恢复设备像素密度。
    const dpr = overview ? Math.min(this.dpr, OVERVIEW_MAX_DPR) : this.dpr;
    const width = Math.round(this.w * dpr);
    const height = Math.round(this.h * dpr);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.paper;
    ctx.fillRect(0, 0, this.w, this.h);

    if (movingOverview && this.detailTimer === undefined) {
      this.detailTimer = setTimeout(() => {
        this.detailTimer = undefined;
        this.requestRender();
      }, this.cameraQuietAt - now);
    }

    this.drawGrid(s, cx0, cy0, cx1, cy1);

    const me = store.me?.userId;
    const pending = store.pending;
    const visible = overview ? new Set<IndexedLine>() : this.tiles.visibleLines(tiles, bounds);

    // 动画进度
    const prog = new Map<string, { a: LineAnim; t: number }>();
    for (const [id, a] of this.anims) {
      const dur =
        a.kind === "appear"
          ? DUR.appear + DUR.stagger * Math.min(12, (store.lines.get(id)?.text.length ?? 1) - 1)
          : a.kind === "settle"
            ? DUR.settle
            : DUR.move + 25 * M * 8;
      const t = dur <= 0 ? 1 : clamp01((now - a.start) / dur);
      if (t >= 1 || !store.lines.has(id)) this.anims.delete(id);
      else {
        prog.set(id, { a, t });
        animating = true;
      }
    }

    const heldLines = this.held ? store.linesAt(this.held.x, this.held.y).map((l) => l.id) : [];
    const selectedId = store.selected?.lineId;
    const highlighted = new Set(heldLines);
    if (selectedId) highlighted.add(selectedId);
    if (overview) {
      for (const id of highlighted) {
        const entry = this.tiles.get(id);
        if (entry && intersects(entry.bounds, bounds)) visible.add(entry);
      }
      const source = pending?.sourceId && this.tiles.get(pending.sourceId);
      if (source && intersects(source.bounds, bounds)) visible.add(source);
    }
    for (const [id, { a }] of prog) {
      const entry = this.tiles.get(id)!;
      const to = entry.bounds;
      const from = a.fromBounds;
      // 字可能从视口外飞入，也可能在目标诗句离屏后仍可见。
      const motion = from ? {
        x0: Math.min(from.x0, to.x0),
        y0: Math.min(from.y0, to.y0),
        x1: Math.max(from.x1, to.x1),
        y1: Math.max(from.y1, to.y1),
      } : to;
      if (intersects(motion, bounds)) visible.add(entry);
    }
    const drawLines = [...visible].sort((a, b) => a.order - b.order);

    // ---- 诗句底色胶囊 ----
    for (const { line: l, bounds: box, cells } of drawLines) {
      if (!intersects(box, bounds)) continue;
      const faded = pending?.sourceId === l.id;
      const pa = prog.get(l.id);
      let alpha = faded ? 0.22 : 1;
      if (pa?.a.kind === "appear") alpha *= ease.outCubic(clamp01(pa.t * 2));
      if (pa?.a.kind === "move") alpha *= ease.outCubic(clamp01((pa.t - 0.3) / 0.7));
      ctx.globalAlpha = alpha;
      const mine = l.authorId === me;
      const hue = hashHue(l.authorId);
      const hi = highlighted.has(l.id);
      ctx.fillStyle = hi ? `rgba(${COLORS.accent}, 0.16)` : mine ? COLORS.mine : `hsla(${hue}, 38%, 42%, 0.10)`;
      this.capsuleWorld(l.x * CELL, l.y * CELL, cells.length, l.o, 3 * z);
      ctx.fill();
      if (hi) {
        ctx.save();
        ctx.shadowColor = `rgba(${COLORS.accent}, 0.45)`;
        ctx.shadowBlur = 12;
        ctx.strokeStyle = `rgba(${COLORS.accent}, 0.9)`;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.strokeStyle = mine ? COLORS.mineEdge : `hsla(${hue}, 38%, 40%, 0.28)`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      // 反向排布：在首字外侧画一个小箭头，提示阅读方向
      if (isReversed(l.o) && s >= 16) {
        const [dx, dy] = step(l.o);
        const c = this.toScreen((l.x + 0.5) * CELL, (l.y + 0.5) * CELL);
        const tip = { x: c.x - dx * s * 0.355, y: c.y - dy * s * 0.355 };
        const len = s * 0.1;
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(tip.x - dx * len - dy * len, tip.y - dy * len - dx * len);
        ctx.lineTo(tip.x - dx * len + dy * len, tip.y - dy * len + dx * len);
        ctx.closePath();
        ctx.fillStyle = hi ? `rgba(${COLORS.accent}, 0.9)` : `hsla(${hue}, 38%, 36%, 0.55)`;
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // ---- 删除中的诗句（淡出） ----
    this.ghosts = this.ghosts.filter((g) => now - g.start < DUR.ghost);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const g of this.ghosts) {
      const t = clamp01((now - g.start) / DUR.ghost);
      animating = true;
      ctx.globalAlpha = (1 - t) * 0.9;
      ctx.fillStyle = `rgba(120, 100, 80, 0.18)`;
      this.capsule(g.line, 3 * z + t * 6 * z);
      ctx.fill();
      ctx.font = `${Math.round(s * 0.66)}px ${FONT}`;
      ctx.fillStyle = COLORS.ink;
      for (const c of cellsOf(g.line)) {
        if (store.grid.has(`${c.x},${c.y}`)) continue;
        const p = this.toScreen((c.x + 0.5) * CELL, (c.y + 0.5) * CELL);
        const sc = 1 - 0.35 * ease.outCubic(t);
        this.drawChar(c.ch, p.x, p.y - 8 * t * z, s, sc);
      }
    }
    ctx.globalAlpha = 1;

    // 概览将静态字格合成到块图，活动字格按原动画单独绘制。
    const hidden = new Map<string, Set<string>>();
    if (overview) {
      for (const { line, cells } of drawLines) {
        const outlined = highlighted.has(line.id) && line.id !== pending?.sourceId;
        for (const c of cells) {
          const ids = store.grid.get(c.key)!.ids;
          if (!outlined && !ids.every((id) => id === pending?.sourceId || prog.has(id))) continue;
          const key = tileKey(c.x, c.y);
          let set = hidden.get(key);
          if (!set) hidden.set(key, set = new Set());
          set.add(c.key);
        }
      }
      const size = TILE_SIZE * s;
      for (const tile of tiles) {
        const p = this.toScreen(tile.x * CELL, tile.y * CELL);
        const image = this.tiles.image(tile, hidden.get(cellKey(tile.x, tile.y)));
        ctx.drawImage(image, p.x, p.y, size, size);
      }
    }

    // ---- 汉字 ----
    const drawn = new Set<string>();
    ctx.font = `${Math.round(s * 0.66)}px ${FONT}`;
    for (const { line: l, cells } of drawLines) {
      const faded = pending?.sourceId === l.id;
      const pa = prog.get(l.id);
      cells.forEach((c, i) => {
        const k = c.key;
        if (overview && !hidden.get(tileKey(c.x, c.y))?.has(k)) return;
        if (drawn.has(k)) return;
        const ids = store.grid.get(k)!.ids;
        const shared = ids.length > 1;
        // 被拿起的诗句：共享格仍由另一句正常绘制
        if (faded && shared) return;
        // 共享格若另一句没有动画，则按静态绘制，避免闪烁
        const anim = pa && !ids.some((id) => id !== l.id && !prog.has(id)) ? pa : undefined;
        drawn.add(k);
        const cx = (c.x + 0.5) * CELL;
        const cy = (c.y + 0.5) * CELL;
        let p = this.toScreen(cx, cy);
        let alpha = faded ? 0.28 : 1;
        let scale = 1;
        let bleed = 0;
        if (anim) {
          const { a, t } = anim;
          if (a.kind === "appear") {
            const total = DUR.appear + DUR.stagger * Math.min(12, cells.length - 1);
            const lt = clamp01((t * total - i * DUR.stagger) / DUR.appear);
            alpha *= ease.outCubic(lt);
            scale = 1.45 - 0.45 * ease.outCubic(lt);
            bleed = 1 - lt;
          } else if (a.kind === "settle") {
            scale = 1.12 - 0.12 * ease.outBack(t);
            bleed = (1 - t) * 0.6;
          } else if (a.kind === "move" && a.from) {
            const total = DUR.move + 25 * M * 8;
            const lt = clamp01((t * total - Math.min(i, 8) * 25 * M) / DUR.move);
            const from = a.from[Math.min(i, a.from.length - 1)];
            const kk = ease.inOutCubic(lt);
            p = this.toScreen(lerp(from.x, cx, kk), lerp(from.y, cy, kk));
            scale = 1 + 0.18 * Math.sin(lt * Math.PI);
          }
        }
        if (p.x < -s || p.x > this.w + s || p.y < -s || p.y > this.h + s) return;
        if (s < GLYPH_SIZE) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = OVERVIEW_INK;
          ctx.fillRect(p.x - s * 0.3, p.y - s * 0.3, s * 0.6, s * 0.6);
          return;
        }
        if (bleed > 0) {
          // 墨晕
          ctx.globalAlpha = 0.22 * bleed;
          const r = s * (0.25 + 0.55 * (1 - bleed));
          const grd = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
          grd.addColorStop(0, "rgba(43,38,34,0.9)");
          grd.addColorStop(1, "rgba(43,38,34,0)");
          ctx.fillStyle = grd;
          ctx.beginPath();
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = alpha;
        if (shared && !anim) {
          ctx.strokeStyle = COLORS.share;
          ctx.lineWidth = Math.max(1, 1.4 * z);
          ctx.beginPath();
          ctx.arc(p.x, p.y, s * 0.44, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = COLORS.ink;
        this.drawChar(c.ch, p.x, p.y, s, scale);
      });
    }
    ctx.globalAlpha = 1;

    // ---- 落定涟漪 ----
    this.ripples = this.ripples.filter((r) => now - r.start < DUR.ripple);
    for (const r of this.ripples) {
      const t = (now - r.start) / DUR.ripple;
      if (t < 0) {
        animating = true;
        continue;
      }
      animating = true;
      ctx.strokeStyle = `rgba(${COLORS.accent}, ${0.55 * (1 - t)})`;
      ctx.lineWidth = 2 * (1 - t) + 0.5;
      this.capsule(r.g, 3 * z - ease.outCubic(t) * 16);
      ctx.stroke();
    }
    this.cellRipples = this.cellRipples.filter((r) => now - r.start < DUR.cellRipple);
    for (const r of this.cellRipples) {
      const t = (now - r.start) / DUR.cellRipple;
      animating = true;
      if (t < 0) continue;
      const p = this.toScreen((r.x + 0.5) * CELL, (r.y + 0.5) * CELL);
      ctx.strokeStyle = `rgba(${COLORS.accent}, ${0.7 * (1 - t)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, s * (0.44 + 0.5 * ease.outCubic(t)), 0, Math.PI * 2);
      ctx.stroke();
    }

    // ---- 选中格标记（以此字接句的位置） ----
    if (store.selected && !pending) {
      const p = this.toScreen((store.selected.x + 0.5) * CELL, (store.selected.y + 0.5) * CELL);
      ctx.fillStyle = `rgba(${COLORS.accent}, 0.9)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y + s * 0.42, Math.max(2, s * 0.05), 0, Math.PI * 2);
      ctx.fill();
    }

    // ---- 长按进度环 ----
    if (this.mode === "maybe" && this.pointers.size === 1) {
      animating = true;
      const el = now - this.downAt;
      if (el > RING_DELAY) {
        const t = clamp01((el - RING_DELAY) / (LONG_PRESS_MS - RING_DELAY));
        const { x, y } = this.start;
        ctx.strokeStyle = `rgba(${COLORS.accent}, 0.18)`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(x, y, 30, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(${COLORS.accent}, 0.85)`;
        ctx.beginPath();
        ctx.arc(x, y, 30, -Math.PI / 2, -Math.PI / 2 + t * Math.PI * 2);
        ctx.stroke();
      }
    }
    if (this.held && heldLines.length === 0) {
      const p = this.toScreen(this.held.x * CELL, this.held.y * CELL);
      ctx.strokeStyle = `rgba(${COLORS.accent}, 0.9)`;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      this.roundRect(p.x + 2, p.y + 2, s - 4, s - 4, s * 0.2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // ---- 他人正在拖动的影子块 ----
    if (this.drawPresences(now, dt, s, z)) animating = true;

    // ---- 待定块（活字） ----
    if (pending) {
      if (this.drawPending(pending, now, dt, s, z)) animating = true;
    } else {
      this.pv.ref = null;
    }

    // ---- 冲突闪烁 ----
    if (store.flash && now < store.flash.until) {
      const t = (store.flash.until - now) / 1200;
      ctx.fillStyle = `rgba(200, 45, 35, ${0.4 * Math.abs(Math.sin(t * Math.PI * 3))})`;
      for (const c of store.flash.cells) {
        const p = this.toScreen(c.x * CELL, c.y * CELL);
        this.roundRect(p.x + 1, p.y + 1, s - 2, s - 2, s * 0.15);
        ctx.fill();
      }
      animating = true;
    }

    // ---- 他人操作的署名 ----
    this.labels = this.labels.filter((l) => now - l.start < DUR.label);
    for (const l of this.labels) {
      const t = (now - l.start) / DUR.label;
      animating = true;
      const r = this.rectOf(l.g);
      ctx.globalAlpha = t < 0.1 ? t / 0.1 : t > 0.7 ? (1 - t) / 0.3 : 1;
      this.label(l.text, r.left, r.top - 6 - 10 * ease.outCubic(Math.min(1, t * 3)), l.color);
      ctx.globalAlpha = 1;
    }

    if (animating) this.requestRender();
    this.cb.onFrame();
  }

  private drawGrid(s: number, cx0: number, cy0: number, cx1: number, cy1: number) {
    const ctx = this.ctx;
    if (s >= 18) {
      ctx.strokeStyle = COLORS.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = cx0; x <= cx1; x++) {
        const sx = Math.round(this.toScreen(x * CELL, 0).x) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, this.h);
      }
      for (let y = cy0; y <= cy1; y++) {
        const sy = Math.round(this.toScreen(0, y * CELL).y) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(this.w, sy);
      }
      ctx.stroke();
    }
    const o = this.toScreen(0, 0);
    ctx.fillStyle = "rgba(181,65,44,0.35)";
    ctx.beginPath();
    ctx.arc(o.x, o.y, Math.max(2, 3 * this.cam.z), 0, Math.PI * 2);
    ctx.fill();
  }

  private drawChar(ch: string, x: number, y: number, s: number, scale: number) {
    const ctx = this.ctx;
    if (scale !== 1) {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);
      ctx.fillText(ch, 0, s * 0.03);
      ctx.restore();
    } else {
      ctx.fillText(ch, x, y + s * 0.03);
    }
  }

  private drawPresences(now: number, dt: number, s: number, z: number): boolean {
    const { ctx, store } = this;
    let animating = false;
    const k = 1 - Math.exp(-dt / 90);
    for (const id of this.presVis.keys()) if (!store.presences.get(id)?.drag) this.presVis.delete(id);
    for (const [userId, pr] of store.presences) {
      const d = pr.drag;
      if (!d) continue;
      const key = `${d.text}|${d.o}`;
      let vis = this.presVis.get(userId);
      const tx = d.x * CELL;
      const ty = d.y * CELL;
      if (!vis || vis.key !== key || M === 0) {
        vis = { x: tx, y: ty, key };
        this.presVis.set(userId, vis);
      } else {
        vis.x += (tx - vis.x) * k;
        vis.y += (ty - vis.y) * k;
        if (Math.abs(tx - vis.x) + Math.abs(ty - vis.y) > 0.5) animating = true;
      }
      const color = `hsl(${hashHue(userId)}, 45%, 38%)`;
      const n = charsOf(d.text).length;
      const [dx, dy] = step(d.o);
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      this.capsuleWorld(vis.x, vis.y, n, d.o, 2 * z);
      ctx.stroke();
      ctx.setLineDash([]);
      if (s >= 14) {
        ctx.fillStyle = COLORS.ink;
        ctx.font = `${Math.round(s * 0.66)}px ${FONT}`;
        charsOf(d.text).forEach((ch, i) => {
          const p = this.toScreen(vis!.x + (dx * i + 0.5) * CELL, vis!.y + (dy * i + 0.5) * CELL);
          this.drawChar(ch, p.x, p.y, s, 1);
        });
      }
      ctx.globalAlpha = 1;
      const p = this.toScreen(vis.x, vis.y);
      this.label(store.memberName(userId), p.x, p.y - 6, color);
    }
    return animating;
  }

  private drawPending(p: Pending, now: number, dt: number, s: number, z: number): boolean {
    const { ctx, store } = this;
    const pv = this.pv;
    const check = store.pendingCheck;
    const targets = cellsOf(p);
    let animating = false;

    if (pv.ref !== p || pv.tiles.length !== targets.length) {
      const fresh = pv.ref !== p;
      pv.ref = p;
      pv.tiles = targets.map((c) => ({ x: c.x * CELL, y: c.y * CELL }));
      if (fresh) {
        pv.born = now;
        pv.picked = !!p.sourceId;
        pv.lift = 0;
      }
    }

    // 吸附到格子的弹性跟随
    const k = M === 0 ? 1 : 1 - Math.exp(-dt / (store.dragging ? 38 : 65));
    targets.forEach((c, i) => {
      const t = pv.tiles[i];
      const tx = c.x * CELL;
      const ty = c.y * CELL;
      t.x += (tx - t.x) * k;
      t.y += (ty - t.y) * k;
      if (Math.abs(tx - t.x) + Math.abs(ty - t.y) > 0.3) animating = true;
      else {
        t.x = tx;
        t.y = ty;
      }
    });
    const liftTarget = store.dragging ? 1 : 0;
    pv.lift += (liftTarget - pv.lift) * (M === 0 ? 1 : 1 - Math.exp(-dt / 70));
    if (Math.abs(liftTarget - pv.lift) > 0.01) animating = true;

    // 拖动时每跨一格轻震一下
    const cellKey = `${p.x},${p.y},${p.o}`;
    if (store.dragging && pv.lastCell && pv.lastCell !== cellKey) haptic("tick");
    pv.lastCell = cellKey;

    let shakeX = 0;
    const st = now - store.shakeAt;
    if (st >= 0 && st < DUR.shake) {
      const t = st / DUR.shake;
      shakeX = Math.sin(t * Math.PI * 7) * 9 * (1 - t);
      animating = true;
    }

    const conflictKeys = new Set(check?.conflicts.map((c) => `${c.x},${c.y}`));
    const shareKeys = new Set(check?.shares.map((c) => `${c.x},${c.y}`));
    const submitting = p.status === "submit";
    const bad = !!check && !check.ok;
    const baseAlpha = submitting ? 0.55 + 0.2 * Math.sin(now / 160) : 1;
    if (submitting) animating = true;

    const lift = pv.lift;
    targets.forEach((c, i) => {
      const key = `${c.x},${c.y}`;
      const tile = pv.tiles[i];
      const sp = this.toScreen(tile.x, tile.y);
      const cx = sp.x + s / 2 + shakeX;
      const cy = sp.y + s / 2 - lift * 5;

      let born = 1;
      let alpha = baseAlpha;
      const bt = now - pv.born;
      if (pv.picked) {
        const t = clamp01(bt / DUR.born);
        born = 1 + 0.1 * Math.sin(t * Math.PI);
        if (t < 1) animating = true;
      } else {
        const t = clamp01((bt - i * 35 * M) / DUR.born);
        born = 0.35 + 0.65 * ease.outBack(t);
        alpha *= clamp01(t * 2);
        if (t < 1) animating = true;
      }
      const scale = (1 + 0.07 * lift) * born;
      const half = s * 0.465 * scale;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.shadowColor = `rgba(70, 40, 15, ${0.2 + 0.18 * lift})`;
      ctx.shadowBlur = 4 + 14 * lift;
      ctx.shadowOffsetY = 2 + 8 * lift;
      const conflict = conflictKeys.has(key);
      ctx.fillStyle = conflict ? "#f6dcd6" : shareKeys.has(key) ? COLORS.shareTile : COLORS.tile;
      this.roundRect(cx - half, cy - half, half * 2, half * 2, s * 0.14 * scale);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = alpha;
      if (conflict) {
        ctx.fillStyle = COLORS.conflict;
        this.roundRect(cx - half, cy - half, half * 2, half * 2, s * 0.14 * scale);
        ctx.fill();
        this.hatch(cx - half, cy - half, half * 2);
      }
      ctx.strokeStyle = bad ? COLORS.conflictEdge : "rgba(43,38,34,0.75)";
      ctx.lineWidth = bad ? 1.8 : 1.2;
      if (submitting) ctx.setLineDash([5, 3]);
      this.roundRect(cx - half, cy - half, half * 2, half * 2, s * 0.14 * scale);
      ctx.stroke();
      ctx.setLineDash([]);
      if (s >= 12) {
        ctx.fillStyle = conflict ? COLORS.conflictInk : COLORS.ink;
        ctx.font = `${Math.round(s * 0.66)}px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        this.drawChar(c.ch, cx, cy, s, scale);
      }
      if (i === p.grab && targets.length > 1) {
        ctx.fillStyle = `rgba(${COLORS.accent}, 0.85)`;
        ctx.beginPath();
        ctx.arc(cx - half + s * 0.13, cy - half + s * 0.13, Math.max(2, s * 0.05), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    });

    // 共享交叉格的连接提示
    for (const sh of check?.shares ?? []) {
      const pt = this.toScreen((sh.x + 0.5) * CELL, (sh.y + 0.5) * CELL);
      ctx.strokeStyle = "rgba(63, 125, 88, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pt.x + shakeX, pt.y - lift * 5, s * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    void z;
    return animating;
  }

  private capsule(l: Geom, inset: number) {
    this.capsuleWorld(l.x * CELL, l.y * CELL, charsOf(l.text).length, l.o, inset);
  }

  private capsuleWorld(wx: number, wy: number, n: number, o: Orientation, inset: number) {
    const [dx, dy] = step(o);
    const ex = wx + dx * (n - 1) * CELL;
    const ey = wy + dy * (n - 1) * CELL;
    const a = this.toScreen(Math.min(wx, ex), Math.min(wy, ey));
    const c = this.toScreen(Math.max(wx, ex) + CELL, Math.max(wy, ey) + CELL);
    const s = CELL * this.cam.z;
    this.roundRect(a.x + inset, a.y + inset, c.x - a.x - inset * 2, c.y - a.y - inset * 2, s * 0.32);
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number) {
    const ctx = this.ctx;
    if (w < 0 || h < 0) {
      ctx.beginPath();
      return;
    }
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  private hatch(x: number, y: number, size: number) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, size, size);
    ctx.clip();
    ctx.strokeStyle = "rgba(160, 30, 20, 0.4)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let d = -size; d < size; d += 7) {
      ctx.moveTo(x + d, y + size);
      ctx.lineTo(x + d + size, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  private label(text: string, x: number, y: number, color: string) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `12px system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 12;
    ctx.fillStyle = color;
    this.roundRect(x, y - 18, w, 20, 7);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + 6, y - 8);
    ctx.restore();
  }
}
