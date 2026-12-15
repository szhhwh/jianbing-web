// 盘面相机、手势和逐帧调度。
import { cellsOf, lineBounds, type Orientation } from "../../shared/rules";
import type { Line } from "../../shared/protocol";
import type { RoomStore } from "../room/store";
import { clamp01, ease } from "../ui/motion";
import { BoardRenderer } from "./BoardRenderer";
import { fixedBoardZoom } from "./layout";
import { CELL, lerp, M } from "./style";

export { CELL } from "./style";

const MOVE_TOL = 9;
const MAX_TAP_MS = 450;
const MIN_Z = 0.2;
const MAX_Z = 3;
const CAMERA_ANIMATION_MS = 420 * M;

export interface CellInfo {
  x: number;
  y: number;
  lines: Line[];
}

export interface BoardCallbacks {
  onTap(info: CellInfo): void;
  onFrame(): void;
}

type Mode = "idle" | "maybe" | "pan" | "pinch" | "drag" | "done";
type Cam = { x: number; y: number; z: number };
type Geom = { text: string; o: Orientation; x: number; y: number };

export class Board {
  cam: Cam = { x: CELL / 2, y: CELL / 2, z: 1 };
  locatedId?: string;
  private previousCam?: Cam;
  w = 0;
  h = 0;
  zoomFocus: { x: number; y: number } | null = null;
  /** 屏幕上被顶栏、底栏遮挡的高度 */
  insets = { top: 0, bottom: 0 };

  private dpr = 1;
  private renderer: BoardRenderer;
  private raf = 0;
  private lastFrame = performance.now();

  // 手势
  private pointers = new Map<number, { x: number; y: number }>();
  private mode: Mode = "idle";
  private start = { x: 0, y: 0 };
  private downAt = 0;
  private last = { x: 0, y: 0 };
  private panSamples: Array<{ x: number; y: number; t: number }> = [];
  private pinch: { dist: number; mx: number; my: number; cam: Cam } | null = null;
  private dragOffset = { x: 0, y: 0 };
  private dragFinger = { x: 0, y: 0 };
  private autoPan = { vx: 0, vy: 0 };
  private autoRaf = 0;

  // 相机动画
  private camAnim: { from: Cam; to: Cam; start: number; dur: number } | null = null;
  private fling: { vx: number; vy: number } | null = null;
  private camSaveTimer: ReturnType<typeof setTimeout> | null = null;

  private ro: ResizeObserver;
  private unsubs: Array<() => void> = [];

  constructor(
    private viewport: HTMLElement,
    private store: RoomStore,
    private cb: BoardCallbacks,
  ) {
    this.renderer = new BoardRenderer(viewport, store, this, () => this.requestRender());
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(viewport);
    this.loadCam();
    this.resize();
    this.unsubs.push(store.subscribe(() => this.requestRender()));
    this.unsubs.push(store.onLine((e) => this.renderer.onLineEvent(e)));

    viewport.addEventListener("pointerdown", this.onDown);
    viewport.addEventListener("pointermove", this.onMove);
    viewport.addEventListener("pointerup", this.onUp);
    viewport.addEventListener("pointercancel", this.onCancel);
    viewport.addEventListener("wheel", this.onWheel, { passive: false });
    viewport.addEventListener("contextmenu", this.onContext);
  }

  destroy() {
    this.clearLocation();
    this.ro.disconnect();
    this.unsubs.forEach((u) => u());
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.autoRaf);
    this.renderer.destroy();
    if (this.camSaveTimer) {
      clearTimeout(this.camSaveTimer);
      this.saveCam();
    }
    this.viewport.removeEventListener("pointerdown", this.onDown);
    this.viewport.removeEventListener("pointermove", this.onMove);
    this.viewport.removeEventListener("pointerup", this.onUp);
    this.viewport.removeEventListener("pointercancel", this.onCancel);
    this.viewport.removeEventListener("wheel", this.onWheel);
    this.viewport.removeEventListener("contextmenu", this.onContext);
  }

  private onContext = (e: Event) => e.preventDefault();

  // ---------------- 相机 ----------------

  private get camKey() {
    return `jb:cam:${this.store.storageId}`;
  }

  private loadCam() {
    if (this.store.readOnly) return;
    try {
      const c = JSON.parse(localStorage.getItem(this.camKey) ?? "null");
      if (c && Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z)) this.cam = c;
    } catch {
      // ignore
    }
  }

  get hasSavedCam() {
    if (this.store.readOnly) return false;
    try {
      return localStorage.getItem(this.camKey) !== null;
    } catch {
      return false;
    }
  }

  private camChanged() {
    this.requestRender();
    if (this.locatedId) return;
    const size = this.store.size;
    if (size) {
      const offset = (this.insets.top - this.insets.bottom) / (2 * this.cam.z);
      this.cam.x = Math.max(CELL / 2, Math.min(this.cam.x, (size.width - 0.5) * CELL));
      this.cam.y = Math.max(CELL / 2, Math.min(this.cam.y + offset, (size.height - 0.5) * CELL)) - offset;
    }
    if (this.camSaveTimer || this.store.readOnly) return;
    this.camSaveTimer = setTimeout(() => {
      this.camSaveTimer = null;
      this.saveCam();
    }, 500);
  }

  private saveCam() {
    if (this.store.boardDeleted || !this.store.synced) return;
    try {
      localStorage.setItem(this.camKey, JSON.stringify(this.previousCam ?? this.cam));
    } catch {
      // ignore
    }
  }

  private stopCamMotion() {
    this.camAnim = null;
    this.fling = null;
  }

  locateLine(line: Line, area: DOMRect) {
    const bounds = lineBounds(line);
    const viewport = this.viewport.getBoundingClientRect();
    const zoom = Math.min(1, Math.max(1, area.width - 32) / ((bounds.x1 - bounds.x0 + 1) * CELL),
      Math.max(1, area.height - 24) / ((bounds.y1 - bounds.y0 + 1) * CELL));
    const target = {
      x: (bounds.x0 + bounds.x1 + 1) * CELL / 2,
      y: (bounds.y0 + bounds.y1 + 1) * CELL / 2 + (viewport.top + viewport.height / 2 - area.top - area.height / 2) / zoom,
      z: zoom,
    };
    const current = this.camAnim?.to ?? this.cam;
    const changed = this.locatedId !== line.id;
    if (!changed && target.x === current.x && target.y === current.y && target.z === current.z) return;
    const duration = this.locatedId && changed ? CAMERA_ANIMATION_MS : 0;
    this.stopCamMotion();
    this.previousCam ??= this.cam;
    this.locatedId = line.id;
    this.viewport.toggleAttribute("data-locating", true);
    this.animateCam(target, duration);
    if (changed) this.renderer.locate(line, duration);
  }

  clearLocation(mode: "restore" | "keep" = "restore") {
    if (!this.previousCam) return;
    // 切换到下一处途中直接回盘时，落在目标诗句上。
    this.cam = mode === "keep" ? this.camAnim?.to ?? this.cam : this.previousCam;
    this.stopCamMotion();
    this.viewport.removeAttribute("data-locating");
    this.previousCam = undefined;
    this.locatedId = undefined;
    if (mode === "keep") this.camChanged();
    else this.requestRender();
  }

  animateCam(to: Cam, dur = CAMERA_ANIMATION_MS, zoomFocus: { x: number; y: number } | null = null) {
    this.zoomFocus = zoomFocus;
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
    const r = this.viewport.getBoundingClientRect();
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
    const size = this.store.size;
    if (size && size.width * CELL * this.cam.z <= this.w && size.height * CELL * this.cam.z <= this.h) {
      return { x: Math.floor(size.width / 2), y: Math.floor(size.height / 2) };
    }
    const sy = this.insets.top + (this.h - this.insets.top - this.insets.bottom) / 2;
    return this.cellAt(this.w / 2, sy);
  }

  /** 把某格移动到屏幕上方（用于就地输入时避开键盘） */
  focusCell(x: number, y: number, fraction = 0.3) {
    const targetSy = this.insets.top + (this.h - this.insets.top) * fraction;
    const z = this.cam.z;
    this.animateCam({ x: (x + 0.5) * CELL, y: (y + 0.5) * CELL - (targetSy - this.h / 2) / z, z });
  }

  private get minZoom() {
    const size = this.store.size;
    return size ? Math.min(MIN_Z, fixedBoardZoom(size, this.w, this.h - this.insets.top - this.insets.bottom)) : MIN_Z;
  }

  zoomBy(f: number, sx = this.w / 2, sy = this.h / 2, animate = false) {
    const base = this.camAnim ? this.camAnim.to : this.cam;
    const z = Math.min(MAX_Z, Math.max(this.minZoom, base.z * f));
    const focus = this.toWorld(sx, sy, base);
    const to = { x: focus.x - (sx - this.w / 2) / z, y: focus.y - (sy - this.h / 2) / z, z };
    if (animate) this.animateCam(to, 260 * M, focus);
    else {
      this.stopCamMotion();
      this.zoomFocus = focus;
      this.cam = to;
      this.camChanged();
    }
  }

  fitAll(immediate = false) {
    if (this.locatedId) return;
    const { lines, size } = this.store;
    const usableH = Math.max(100, this.h - this.insets.top - this.insets.bottom);
    let to: Cam;
    if (size) {
      to = { x: size.width * CELL / 2, y: size.height * CELL / 2, z: fixedBoardZoom(size, this.w, usableH) };
    } else if (!lines.size) {
      to = { x: CELL / 2, y: CELL / 2, z: 1 };
    } else {
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      for (const l of lines.values()) {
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
    this.animateCam(to, immediate ? 0 : CAMERA_ANIMATION_MS);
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

  ensurePendingVisible(actionBarSpace = 0) {
    if (this.locatedId) return;
    const r = this.pendingRect();
    if (!r) return;
    const pad = this.store.size ? 16 : 32;
    const bottom = this.h - this.insets.bottom - pad - actionBarSpace;
    if (this.store.size && this.cam.z < 0.5) {
      const center = this.toWorld((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      const availableHeight = Math.max(100, bottom - this.insets.top - pad);
      const zoom = Math.min(1, Math.max(64, this.w - 2 * pad) * this.cam.z / (r.right - r.left),
        availableHeight * this.cam.z / (r.bottom - r.top));
      const targetY = this.insets.top + pad + availableHeight / 2;
      this.animateCam({ x: center.x, y: center.y - (targetY - this.h / 2) / zoom, z: zoom });
      return;
    }
    let dx = 0,
      dy = 0;
    if (r.left < pad) dx = r.left - pad;
    else if (r.right > this.w - pad) dx = r.right - (this.w - pad);
    if (r.top < this.insets.top + pad) dy = r.top - this.insets.top - pad;
    else if (r.bottom > bottom) dy = r.bottom - bottom;
    if (dx || dy) this.animateCam({ x: this.cam.x + dx / this.cam.z, y: this.cam.y + dy / this.cam.z, z: this.cam.z });
  }

  // ---------------- 手势 ----------------

  private local(e: PointerEvent) {
    const r = this.viewport.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private pendingIndexAt(sx: number, sy: number): number {
    const p = this.store.pending;
    if (!p || p.status !== "edit") return -1;
    const c = this.cellAt(sx, sy);
    return cellsOf(p).findIndex((k) => k.x === c.x && k.y === c.y);
  }

  private infoAt(sx: number, sy: number): CellInfo {
    const { x, y } = this.cellAt(sx, sy);
    return { x, y, lines: this.store.linesAt(x, y) };
  }

  private onDown = (e: PointerEvent) => {
    // 防止盘面触摸生成的模拟鼠标事件抢走输入框焦点。
    if (e.pointerType === "touch") e.preventDefault();
    const pt = this.local(e);
    this.viewport.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, pt);
    this.stopCamMotion();

    if (this.pointers.size === 2) {
      if (this.mode === "drag") this.endDrag();
      const [a, b] = [...this.pointers.values()];
      this.pinch = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        mx: (a.x + b.x) / 2,
        my: (a.y + b.y) / 2,
        cam: { ...this.cam },
      };
      this.mode = "pinch";
      this.requestRender();
      return;
    }
    if (this.pointers.size > 2) return;

    this.start = pt;
    this.last = pt;
    this.downAt = e.timeStamp;
    this.panSamples = [{ ...pt, t: performance.now() }];
    const idx = this.pendingIndexAt(pt.x, pt.y);
    if (idx >= 0) {
      this.beginDrag(pt, idx);
      return;
    }
    this.mode = "maybe";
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
        const z = Math.min(MAX_Z, Math.max(this.minZoom, (c0.z * dist) / this.pinch.dist));
        const wp = this.toWorld(this.pinch.mx, this.pinch.my, c0);
        this.zoomFocus = wp;
        this.cam = { x: wp.x - (mx - this.w / 2) / z, y: wp.y - (my - this.h / 2) / z, z };
        this.camChanged();
        return;
      }
      case "maybe":
        if (Math.hypot(pt.x - this.start.x, pt.y - this.start.y) > MOVE_TOL) {
          this.mode = "pan";
          this.last = this.start;
          this.onMove(e);
        }
        return;
      case "pan": {
        this.zoomFocus = null;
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
    if (this.mode === "pinch") {
      this.mode = this.pointers.size === 0 ? "idle" : "done";
      this.requestRender();
      return;
    }
    if (this.pointers.size > 0) return;
    const mode = this.mode;
    this.mode = "idle";
    this.requestRender();
    if (cancelled) {
      if (mode === "drag") this.endDrag();
      return;
    }
    if (mode === "maybe" && e.timeStamp - this.downAt < MAX_TAP_MS) {
      this.cb.onTap(this.infoAt(this.start.x, this.start.y));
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
      this.zoomFocus = null;
      this.cam.x += e.deltaX / this.cam.z;
      this.cam.y += e.deltaY / this.cam.z;
      this.camChanged();
    }
  };

  // ---------------- 渲染 ----------------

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
    this.renderer.syncTiles();
    const now = performance.now();
    const dt = Math.min(64, now - this.lastFrame);
    this.lastFrame = now;
    const cameraAnimating = this.stepCamera(now, dt);
    const zooming = this.mode === "pinch" || !!(this.camAnim && this.camAnim.from.z !== this.camAnim.to.z);
    const painting = this.renderer.render(now, dt, this.dpr, zooming);
    if (cameraAnimating || painting) this.requestRender();
    this.cb.onFrame();
  }
}
