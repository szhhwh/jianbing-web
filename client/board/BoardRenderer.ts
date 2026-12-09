import { cellKey, cellsOf, charsOf, lineBounds, step, type Orientation } from "../../shared/rules";
import { t } from "../../shared/i18n";
import type { Line } from "../../shared/protocol";
import type { LineEvent, Pending, RoomStore } from "../room/store";
import { clamp01, ease, haptic, reducedMotion } from "../ui/motion";
import { BOARD_FONT, hashHue } from "./appearance";
import { BoardSurface } from "./BoardSurface";
import { BoardTiles, intersects, TILE_SIZE, tileKey, type Bounds, type IndexedLine, type TileView } from "./BoardTiles";
import { OverlayDamage, type PaintBounds } from "./OverlayDamage";
import { OverviewImages, OVERVIEW_INK } from "./OverviewImages";
import { canReuseBoardRaster } from "./raster-reuse";

export const CELL = 44;
export const LONG_PRESS_MS = 450;
const RING_DELAY = 140;
const GLYPH_SIZE = 14;
const DENSE_GLYPH_SIZE = 20;
const CAMERA_QUIET_MS = 120;
const OVERVIEW_MAX_DPR = 1.5;
const MAX_CACHED_PIXELS = 4 * 1024 * 1024;
const MAX_GLYPH_METRICS = 2048;
const MAX_LABEL_LAYOUTS = 128;
const LABEL_FONT = "12px system-ui, sans-serif";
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

type Point = { x: number; y: number };
type Press = Point & { since: number };
type AnimationProgress = { a: LineAnim; t: number };
type PlacementCheck = RoomStore["pendingCheck"];

const NO_HIGHLIGHTS: readonly string[] = [];
const NO_HIGHLIGHT_IDS: ReadonlySet<string> = new Set();
const NO_ANIMATIONS: ReadonlyMap<string, AnimationProgress> = new Map();

interface BaseFrame {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  dpr: number;
  overview: boolean;
  author?: string;
  source?: string;
  selected?: string;
  heldX?: number;
  heldY?: number;
  reusable: boolean;
  overlaid: boolean;
  saved: boolean;
  transient: boolean;
  pendingOnly?: boolean;
  markerX?: number;
  markerY?: number;
}

interface AnimatedFrame {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  dpr: number;
  author?: string;
  damage: PaintBounds | null | false;
  paint?: AnimationPaint;
}

interface AnimationPaint {
  activeIds: readonly string[];
  bands: readonly IndexedLine[];
  glyphs: readonly GlyphPaint[];
}

interface GlyphPaint {
  cell: IndexedLine["cells"][number];
  index: number;
  length: number;
  center: Point;
  shared: boolean;
  animationId?: string;
}

interface LabelLayout {
  width: number;
  bounds: PaintBounds | null;
}

interface BoardView {
  readonly cam: Point & { z: number };
  readonly w: number;
  readonly h: number;
  toScreen(wx: number, wy: number): Point;
  toWorld(sx: number, sy: number): Point;
  rectOf(geometry: Geom): { left: number; top: number; right: number; bottom: number };
}

type Geom = { text: string; o: Orientation; x: number; y: number };

interface LineAnim {
  kind: "appear" | "settle" | "move";
  start: number;
  from?: Array<{ x: number; y: number }>;
  fromBounds?: Bounds;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** 每个字的格心（世界坐标） */
function charCenters(g: Geom) {
  return cellsOf(g).map((c) => ({ x: (c.x + 0.5) * CELL, y: (c.y + 0.5) * CELL }));
}

export class BoardRenderer {
  private ctx: CanvasRenderingContext2D;
  private surface: BoardSurface;
  private tiles = new BoardTiles();
  private overviewImages = new OverviewImages();
  private lastCam = { x: CELL / 2, y: CELL / 2, z: 1 };
  private cameraQuietAt = 0;
  private detailTimer: ReturnType<typeof setTimeout> | undefined;
  private baseFrame: BaseFrame | undefined;
  private baseImage: CanvasRenderingContext2D | undefined;
  private animatedFrame: AnimatedFrame | undefined;
  private overlayDamage = new OverlayDamage();
  private glyphMetrics = new Map<string, TextMetrics>();
  private labelLayouts = new Map<string, LabelLayout>();
  private glyphMetricsFont = "";
  private lastGlyphZoom: number | undefined;

  // 动效
  private anims = new Map<string, LineAnim>();
  private ghosts: Array<{ line: Line; start: number }> = [];
  private ripples: Array<{ g: Geom; start: number }> = [];
  private cellRipples: Array<{ x: number; y: number; start: number }> = [];
  private labels: Array<{ text: string; g: Geom; start: number; color: string }> = [];
  private pv: {
    ref: Pending | null;
    geometry?: Geom;
    targets: ReturnType<typeof cellsOf>;
    check?: PlacementCheck;
    conflicts: Set<string>;
    shares: Set<string>;
    tiles: Array<{ x: number; y: number }>;
    born: number;
    picked: boolean;
    lift: number;
    lastCell: string;
    settledGrab?: number;
  } = { ref: null, targets: [], conflicts: new Set(), shares: new Set(), tiles: [], born: 0, picked: false, lift: 0, lastCell: "" };
  private presVis = new Map<string, { x: number; y: number; text: string; o: Orientation; chars: string[] }>();

  constructor(
    viewport: HTMLElement,
    private store: RoomStore,
    private view: BoardView,
    private requestRender: () => void,
  ) {
    this.surface = new BoardSurface(viewport, this.invalidate);
    this.ctx = this.surface.ctx;
    document.fonts?.addEventListener("loadingdone", this.invalidate);
    document.fonts?.addEventListener("loadingerror", this.invalidate);
  }

  destroy() {
    clearTimeout(this.detailTimer);
    document.fonts?.removeEventListener("loadingdone", this.invalidate);
    document.fonts?.removeEventListener("loadingerror", this.invalidate);
    this.baseImage?.canvas.remove();
    this.surface.destroy();
  }

  private invalidate = () => {
    this.baseFrame = undefined;
    this.animatedFrame = undefined;
    this.glyphMetrics.clear();
    this.labelLayouts.clear();
    this.requestRender();
  };

  syncTiles() {
    if (!this.tiles.sync(this.store.lines)) return false;
    this.overviewImages.clear();
    this.baseFrame = undefined;
    this.animatedFrame = undefined;
    this.anims.clear();
    this.ghosts = [];
    this.ripples = [];
    this.cellRipples = [];
    this.labels = [];
    return true;
  }

  onLineEvent({ prev, next, settle, by }: LineEvent) {
    const replaced = this.syncTiles();
    this.baseFrame = undefined;
    this.animatedFrame = undefined;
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
        text: `${this.store.memberName(by)}${next.deleted ? t("board.deletedBy") : ""}`,
        g: next.deleted && prev ? prev : next,
        start: now,
        color: `hsl(${hashHue(by)}, 42%, 36%)`,
      });
    }
    this.requestRender();
  }

  render(now: number, dt: number, deviceDpr: number, held: Point | null, press: Press | null): boolean {
    const { store, view } = this;
    const { cam, w, h } = view;
    const z = cam.z;
    const s = CELL * z;
    if (cam.x !== this.lastCam.x || cam.y !== this.lastCam.y || z !== this.lastCam.z) {
      this.lastCam = { ...cam };
      this.cameraQuietAt = now + CAMERA_QUIET_MS;
    }
    const tl = view.toWorld(0, 0);
    const br = view.toWorld(w, h);
    const cx0 = Math.floor(tl.x / CELL) - 1;
    const cy0 = Math.floor(tl.y / CELL) - 1;
    const cx1 = Math.ceil(br.x / CELL) + 1;
    const cy1 = Math.ceil(br.y / CELL) + 1;
    const bounds = { x0: cx0, y0: cy0, x1: cx1, y1: cy1 };
    const tileView = this.tiles.view(bounds);
    const movingOverview = s >= GLYPH_SIZE && s <= DENSE_GLYPH_SIZE && now < this.cameraQuietAt &&
      this.tiles.hasDenseView(tileView);
    const overview = s < GLYPH_SIZE || movingOverview;
    // 小方块概览用较低的像素密度，停下后汉字恢复设备像素密度。
    const dpr = overview ? Math.min(deviceDpr, OVERVIEW_MAX_DPR) : deviceDpr;
    const width = Math.round(w * dpr);
    const height = Math.round(h * dpr);
    const coversSurface = w * dpr >= width && h * dpr >= height;
    // Keep one native surface on backends which rasterize the same draw batch differently on another bitmap.
    const useOverviewSurface = dpr < deviceDpr && width * height <= MAX_CACHED_PIXELS && canReuseBoardRaster();
    const resized = this.surface.resize(width, height, useOverviewSurface, coversSurface);
    this.ctx = this.surface.ctx;

    if (movingOverview && this.detailTimer === undefined) {
      this.detailTimer = setTimeout(() => {
        this.detailTimer = undefined;
        this.requestRender();
      }, this.cameraQuietAt - now);
    }

    const prog = this.lineProgress(now, bounds);
    this.ghosts = this.ghosts.filter((g) => now - g.start < DUR.ghost);
    const heldLines = held ? store.linesAt(held.x, held.y).map((l) => l.id) : NO_HIGHLIGHTS;
    const pending = store.pending;
    const emptyHold = held && heldLines.length === 0 ? held : null;
    const lineAnimating = this.anims.size > 0 || this.ghosts.length > 0;
    const shakeAge = now - store.shakeAt;
    // Compositing the cached base before the moving shadow can round its edges differently.
    const pendingShaking = !!pending && shakeAge >= 0 && shakeAge < DUR.shake;
    if ((lineAnimating || this.animatedFrame?.paint) && now >= this.cameraQuietAt &&
        coversSurface && !overview && !pending && !held && !press && !store.selected &&
        !(store.flash && now < store.flash.until) && !this.hasRemoteDrag() && document.fonts?.status !== "loading") {
      const damage = this.animationDamage(dpr, resized);
      if (damage === null) return true;
      if (damage) {
        const overlayAnimating = this.paintAnimationDamage(damage, dpr, tileView, now, dt, prog);
        if (overlayAnimating !== undefined) {
          if (lineAnimating || overlayAnimating) return true;
          // The final regional repaint leaves a clean base on the presented canvas.
          this.animatedFrame = undefined;
          this.prepareBase(dpr, overview, resized, held, true);
          return false;
        }
      }
    } else {
      this.animatedFrame = undefined;
    }
    const scene = this.prepareBase(dpr, overview, resized, held,
      coversSurface && width > 0 && height > 0 && !lineAnimating && !pendingShaking);
    const otherEffects = !!((press && now - press.since > RING_DELAY) ||
      this.ripples.length || this.cellRipples.length || this.labels.length || (store.flash && now < store.flash.until) ||
      this.hasRemoteDrag());
    const transient = !!pending || otherEffects;
    const markerX = store.selected?.x;
    const markerY = store.selected?.y;
    if (scene.reusable && scene.markerX === markerX && scene.markerY === markerY) {
      if (pending && scene.pendingOnly && !otherEffects && this.pendingIsUnchanged(pending, now)) {
        return press !== null;
      }
      if (!scene.transient && !transient) {
        this.pv.ref = null;
        this.presVis.clear();
        return press !== null;
      }
    }
    if (!scene.reusable || (scene.overlaid && !scene.saved)) {
      this.drawBase(dpr, tileView, overview, now, prog, heldLines);
    } else if (scene.overlaid) {
      this.restoreBase(dpr);
    }
    if (scene.reusable && transient && !scene.saved) this.saveBase(scene, width, height);
    scene.overlaid = transient || !!(store.selected || emptyHold);
    scene.transient = transient;
    scene.pendingOnly = !!pending && !otherEffects;
    scene.markerX = markerX;
    scene.markerY = markerY;
    this.overlayDamage.clear();
    const overlayAnimating = this.drawOverlays(now, dt, s, z, pending, emptyHold, press);
    return lineAnimating || overlayAnimating;
  }

  private animationDamage(dpr: number, resized: boolean): PaintBounds | null | false | undefined {
    const { cam, w, h } = this.view;
    const author = this.store.me?.userId;
    const frame = this.animatedFrame;
    if (resized || !frame || frame.x !== cam.x || frame.y !== cam.y || frame.z !== cam.z ||
        frame.w !== w || frame.h !== h || frame.dpr !== dpr || frame.author !== author) {
      // Compute before the first full paint so expired effects cannot leave pixels outside the region.
      this.animatedFrame = { ...cam, w, h, dpr, author, damage: this.measureAnimationDamage(dpr) };
      return undefined;
    }
    // An offscreen effect needs no raster transfer, including on browsers that use full repaint below.
    if (frame.damage && !canReuseBoardRaster()) return false;
    return frame.damage;
  }

  private measureAnimationDamage(dpr: number): PaintBounds | null | false {
    const { ctx, view, store } = this;
    const { width, height } = ctx.canvas;
    const z = view.cam.z;
    const s = CELL * z;
    const damage = new OverlayDamage();
    const include = ({ left, top, right, bottom }: PaintBounds, pad: number) => {
      damage.include(left - pad, top - pad, right - left + 2 * pad, bottom - top + 2 * pad);
    };

    const chars = new Set<string>();
    for (const id of this.anims.keys()) {
      const entry = this.tiles.get(id);
      if (entry) for (const { ch } of entry.cells) chars.add(ch);
    }
    for (const { line } of this.ghosts) for (const ch of charsOf(line.text)) chars.add(ch);

    ctx.save();
    try {
      ctx.font = `${Math.round(s * 0.66)}px ${BOARD_FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      let ink = 0;
      for (const ch of chars) {
        const m = ctx.measureText(ch);
        ink = Math.max(ink, m.actualBoundingBoxLeft, m.actualBoundingBoxRight,
          m.actualBoundingBoxAscent, m.actualBoundingBoxDescent);
      }
      if (!Number.isFinite(ink)) return false;
      // Enclose the whole motion, including ink spread, scaled glyphs and rising ghosts.
      const pad = Math.max(s * 0.8, 1.45 * (ink + s * 0.03) + 8 * z);
      for (const [id, a] of this.anims) {
        const line = store.lines.get(id);
        if (line) include(view.rectOf(line), pad);
        for (const from of a.from ?? []) {
          const p = view.toScreen(from.x, from.y);
          damage.circle(p.x, p.y, pad);
        }
      }
      for (const { line } of this.ghosts) include(view.rectOf(line), pad);
      for (const { g } of this.ripples) include(view.rectOf(g), 18);
      for (const { x, y } of this.cellRipples) {
        const p = view.toScreen((x + 0.5) * CELL, (y + 0.5) * CELL);
        damage.circle(p.x, p.y, s * 0.94 + 1);
      }

      ctx.font = LABEL_FONT;
      ctx.textAlign = "left";
      for (const { text, g } of this.labels) {
        const { left, top } = view.rectOf(g);
        const bounds = this.labelLayout(text).bounds;
        if (!bounds) return false;
        damage.include(left + bounds.left, top - 16 + bounds.top,
          bounds.right - bounds.left, bounds.bottom - bounds.top + 10);
      }
    } finally {
      ctx.restore();
    }

    const region = damage.deviceBounds(width, height, dpr);
    if (region && (region.right - region.left) * (region.bottom - region.top) >= width * height / 2) return false;
    return region;
  }

  private paintAnimationDamage(
    region: PaintBounds, dpr: number, tileView: TileView, now: number, dt: number,
    prog: ReadonlyMap<string, AnimationProgress>,
  ): boolean | undefined {
    const front = this.ctx;
    const buffer = this.getBuffer(front.canvas.width, front.canvas.height);
    if (!buffer) return;

    // Paint at the original canvas coordinates to preserve native antialiasing at the region's edges.
    let overlayAnimating: boolean;
    this.ctx = buffer;
    try {
      this.drawBase(dpr, tileView, false, now, prog, NO_HIGHLIGHTS, region);
      this.overlayDamage.clear();
      const z = this.view.cam.z;
      overlayAnimating = this.drawOverlays(now, dt, CELL * z, z, null, null, null);
    } finally {
      this.ctx = front;
    }
    const { left, top, right, bottom } = region;
    front.resetTransform();
    front.drawImage(buffer.canvas, left, top, right - left, bottom - top, left, top, right - left, bottom - top);
    front.setTransform(dpr, 0, 0, dpr, 0, 0);
    return overlayAnimating;
  }

  private animationPaint(tileView: TileView, prog: ReadonlyMap<string, AnimationProgress>, region: PaintBounds, dpr: number) {
    const frame = this.animatedFrame!;
    if (frame.paint?.activeIds.length === prog.size && frame.paint.activeIds.every((id) => prog.has(id))) {
      return frame.paint;
    }

    const { view, store } = this;
    const { cam, w, h } = view;
    const s = CELL * cam.z;
    const clip = {
      left: region.left / dpr, top: region.top / dpr, right: region.right / dpr, bottom: region.bottom / dpr,
    };
    const bands: IndexedLine[] = [];
    const glyphs: GlyphPaint[] = [];
    const drawn = new Set<string>();
    const lines = this.drawOrder(tileView, false, prog, NO_HIGHLIGHT_IDS, undefined);
    const pad = 2 / dpr;
    const bandPad = 0.5 + pad;
    this.setGlyphMetricsFont(`${Math.round(s * 0.66)}px ${BOARD_FONT}`);
    const ctx = this.ctx;
    ctx.save();
    try {
      ctx.font = this.glyphMetricsFont;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const entry of lines) {
        const { bounds, line, cells } = entry;
        const start = view.toScreen(bounds.x0 * CELL, bounds.y0 * CELL);
        const end = view.toScreen((bounds.x1 + 1) * CELL, (bounds.y1 + 1) * CELL);
        if (intersects(bounds, tileView.bounds) && end.x >= clip.left - bandPad && end.y >= clip.top - bandPad &&
            start.x <= clip.right + bandPad && start.y <= clip.bottom + bandPad) bands.push(entry);
        const active = prog.has(line.id);
        for (let index = 0; index < cells.length; index++) {
          const cell = cells[index];
          if (drawn.has(cell.key)) continue;
          // Claim the cell in original drawing order before culling the shape or its current position.
          drawn.add(cell.key);
          const ids = store.grid.get(cell.key)!.ids;
          const shared = ids.length > 1;
          const animated = active && !ids.some((id) => id !== line.id && !prog.has(id));
          const center = view.toScreen((cell.x + 0.5) * CELL, (cell.y + 0.5) * CELL);
          if (!animated && (center.x < -s || center.x > w + s || center.y < -s || center.y > h + s ||
              !this.glyphReachesDamage(cell.ch, center, s, cam.z, 1, 0, shared, clip, pad))) continue;
          glyphs.push({ cell, index, length: cells.length, center, shared, animationId: animated ? line.id : undefined });
        }
      }
    } finally {
      ctx.restore();
    }
    return (frame.paint = { activeIds: [...prog.keys()], bands, glyphs });
  }

  private hasRemoteDrag() {
    for (const presence of this.store.presences.values()) if (presence.drag) return true;
    return false;
  }

  private pendingIsUnchanged(p: Pending, now: number) {
    const { pv, store } = this;
    const g = pv.geometry;
    return pv.ref === p && pv.settledGrab === p.grab && pv.check === store.pendingCheck &&
      pv.lift === (store.dragging ? 1 : 0) && p.status === "edit" &&
      now >= store.shakeAt + DUR.shake &&
      g?.x === p.x && g.y === p.y && g.o === p.o && g.text === p.text;
  }

  private prepareBase(dpr: number, overview: boolean, resized: boolean, held: Point | null, fullyPainted: boolean,
  ) {
    const { view: { cam, w, h }, store } = this;
    const author = store.me?.userId;
    const source = store.pending?.sourceId;
    const selected = store.selected?.lineId;
    const heldX = held?.x;
    const heldY = held?.y;
    // A fractional edge which the paper only partially covers must retain the original paint sequence.
    const cacheable = fullyPainted && document.fonts?.status !== "loading";
    const last = this.baseFrame;
    if (cacheable && !resized && last &&
        last.x === cam.x && last.y === cam.y && last.z === cam.z && last.w === w && last.h === h &&
        last.dpr === dpr && last.overview === overview && last.author === author && last.source === source &&
        last.selected === selected && last.heldX === heldX && last.heldY === heldY) {
      last.reusable = canReuseBoardRaster();
      return last;
    }
    const frame: BaseFrame = {
      x: cam.x, y: cam.y, z: cam.z, w, h, dpr, overview, author, source, selected, heldX, heldY,
      reusable: false, overlaid: false, saved: false, transient: false,
    };
    this.baseFrame = cacheable ? frame : undefined;
    return frame;
  }

  private getBuffer(width: number, height: number) {
    if (width * height > MAX_CACHED_PIXELS) return;
    if (!this.baseImage) {
      const image = document.createElement("canvas");
      image.hidden = true;
      // Keep the same document language and text direction as the presented canvas.
      this.ctx.canvas.parentElement?.append(image);
      image.addEventListener("contextlost", this.invalidate);
      image.addEventListener("contextrestored", this.invalidate);
      this.baseImage = image.getContext("2d")!;
    }
    const image = this.baseImage;
    if (image.isContextLost?.()) return;
    if (image.canvas.width !== width) image.canvas.width = width;
    if (image.canvas.height !== height) image.canvas.height = height;
    return image;
  }

  private saveBase(frame: BaseFrame, width: number, height: number) {
    const image = this.getBuffer(width, height);
    if (!image) return;
    image.resetTransform();
    image.drawImage(this.ctx.canvas, 0, 0);
    frame.saved = true;
  }

  private restoreBase(dpr: number) {
    const { ctx, baseImage } = this;
    ctx.resetTransform();
    this.overlayDamage.restore(ctx, baseImage!.canvas, dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private lineProgress(now: number, bounds: Bounds): ReadonlyMap<string, AnimationProgress> {
    if (!this.anims.size) return NO_ANIMATIONS;
    const { lines } = this.store;
    let prog: Map<string, AnimationProgress> | undefined;
    for (const [id, a] of this.anims) {
      const dur =
        a.kind === "appear"
          ? DUR.appear + DUR.stagger * Math.min(12, (lines.get(id)?.text.length ?? 1) - 1)
          : a.kind === "settle"
            ? DUR.settle
            : DUR.move + 25 * M * 8;
      const t = dur <= 0 ? 1 : clamp01((now - a.start) / dur);
      if (t >= 1 || !lines.has(id)) {
        this.anims.delete(id);
        continue;
      }
      const to = this.tiles.get(id)!.bounds;
      const from = a.fromBounds;
      // Keep an entering or leaving glyph active over the full span of its move.
      const motion = from ? {
        x0: Math.min(from.x0, to.x0),
        y0: Math.min(from.y0, to.y0),
        x1: Math.max(from.x1, to.x1),
        y1: Math.max(from.y1, to.y1),
      } : to;
      if (intersects(motion, bounds)) (prog ??= new Map()).set(id, { a, t });
    }

    return prog ?? NO_ANIMATIONS;
  }

  private drawBase(dpr: number, tileView: TileView, overview: boolean, now: number,
    prog: ReadonlyMap<string, AnimationProgress>, heldLines: readonly string[], damage?: PaintBounds,
  ) {
    const { ctx, store, view } = this;
    const { bounds } = tileView;
    const { w, h } = view;
    const sourceId = store.pending?.sourceId;
    const selectedId = store.selected?.lineId;
    const me = store.me?.userId;
    const z = view.cam.z;
    const s = CELL * z;
    ctx.fillStyle = COLORS.paper;
    if (damage) {
      ctx.resetTransform();
      ctx.fillRect(damage.left, damage.top, damage.right - damage.left, damage.bottom - damage.top);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!damage) ctx.fillRect(0, 0, w, h);
    this.drawGrid(s, bounds, damage, dpr);

    const highlightIds = heldLines.length || selectedId ? new Set(heldLines) : undefined;
    if (selectedId) highlightIds?.add(selectedId);
    const highlighted = highlightIds ?? NO_HIGHLIGHT_IDS;
    const paint = damage && this.animationPaint(tileView, prog, damage, dpr);
    const drawLines = paint?.bands ?? this.drawOrder(tileView, overview, prog, highlighted, sourceId);
    const { cam } = view;
    const midX = w / 2;
    const midY = h / 2;
    const inset = 3 * z;
    const leftEdge = damage ? damage.left / dpr : 0;
    const topEdge = damage ? damage.top / dpr : 0;
    const rightEdge = (damage?.right ?? ctx.canvas.width) / dpr;
    const bottomEdge = (damage?.bottom ?? ctx.canvas.height) / dpr;

    // ---- 诗句底色胶囊 ----
    let lineAlpha = 1;
    let lastFill: string | undefined;
    let lastStroke: string | undefined;
    // Keep the padded draw sequence for full frames. Skipping offscreen bands
    // can change antialiasing on visible translucent edges.
    for (const { line: l, bounds: box, fill, stroke, arrow } of drawLines) {
      if (!paint && prog.size && !intersects(box, bounds)) continue;
      const hi = highlighted.has(l.id);
      const left = (box.x0 * CELL - cam.x) * z + midX;
      const top = (box.y0 * CELL - cam.y) * z + midY;
      const right = ((box.x1 + 1) * CELL - cam.x) * z + midX;
      const bottom = ((box.y1 + 1) * CELL - cam.y) * z + midY;
      const faded = sourceId === l.id;
      const pa = prog.get(l.id);
      let alpha = faded ? 0.22 : 1;
      if (pa?.a.kind === "appear") alpha *= ease.outCubic(clamp01(pa.t * 2));
      if (pa?.a.kind === "move") alpha *= ease.outCubic(clamp01((pa.t - 0.3) / 0.7));
      if (alpha !== lineAlpha) ctx.globalAlpha = lineAlpha = alpha;
      const mine = l.authorId === me;
      const lineFill = hi ? `rgba(${COLORS.accent}, 0.16)` : mine ? COLORS.mine : fill;
      if (lineFill !== lastFill) ctx.fillStyle = lastFill = lineFill;
      this.roundRect(left + inset, top + inset, right - left - inset * 2, bottom - top - inset * 2, s * 0.32);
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
        const lineStroke = mine ? COLORS.mineEdge : stroke;
        if (lineStroke !== lastStroke) {
          if (lastStroke === undefined) ctx.lineWidth = 1;
          ctx.strokeStyle = lastStroke = lineStroke;
        }
        ctx.stroke();
      }
      // 反向排布：在首字外侧画一个小箭头，提示阅读方向
      if (arrow && s >= 16) {
        const { dx, dy } = arrow;
        const c = view.toScreen((l.x + 0.5) * CELL, (l.y + 0.5) * CELL);
        const tip = { x: c.x - dx * s * 0.355, y: c.y - dy * s * 0.355 };
        const len = s * 0.1;
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(tip.x - dx * len - dy * len, tip.y - dy * len - dx * len);
        ctx.lineTo(tip.x - dx * len + dy * len, tip.y - dy * len + dx * len);
        ctx.closePath();
        const arrowFill = hi ? `rgba(${COLORS.accent}, 0.9)` : arrow.color;
        if (arrowFill !== lastFill) ctx.fillStyle = lastFill = arrowFill;
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // ---- 删除中的诗句（淡出） ----
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const g of this.ghosts) {
      const t = clamp01((now - g.start) / DUR.ghost);
      ctx.globalAlpha = (1 - t) * 0.9;
      ctx.fillStyle = `rgba(120, 100, 80, 0.18)`;
      this.capsule(g.line, 3 * z + t * 6 * z);
      ctx.fill();
      ctx.font = `${Math.round(s * 0.66)}px ${BOARD_FONT}`;
      ctx.fillStyle = COLORS.ink;
      for (const c of cellsOf(g.line)) {
        if (store.grid.has(`${c.x},${c.y}`)) continue;
        const p = view.toScreen((c.x + 0.5) * CELL, (c.y + 0.5) * CELL);
        const sc = 1 - 0.35 * ease.outCubic(t);
        this.drawChar(c.ch, p.x, p.y - 8 * t * z, s, sc);
      }
    }
    ctx.globalAlpha = 1;

    const font = `${Math.round(s * 0.66)}px ${BOARD_FONT}`;
    if (!overview && !prog.size && !damage) {
      ctx.font = font;
      this.drawStaticGlyphs(tileView, s, z, sourceId, rightEdge, bottomEdge, 2 / dpr, font);
      return;
    }

    // 概览将静态字格合成到块图，活动字格按原动画单独绘制。
    const hidden = overview ? new Map<string, Set<string>>() : undefined;
    if (hidden) {
      for (const { line, cells } of drawLines) {
        const outlined = highlighted.has(line.id) && line.id !== sourceId;
        for (const c of cells) {
          const ids = store.grid.get(c.key)!.ids;
          if (!outlined && !ids.every((id) => id === sourceId || prog.has(id))) continue;
          const key = tileKey(c.x, c.y);
          let set = hidden.get(key);
          if (!set) hidden.set(key, set = new Set());
          set.add(c.key);
        }
      }
      const size = TILE_SIZE * s;
      // Submit every queried tile. Offscreen transfers can affect the rasterized
      // edges of the visible tiles on some Canvas backends.
      for (const tile of tileView.coverage.tiles) {
        const p = view.toScreen(tile.x * CELL, tile.y * CELL);
        const image = this.overviewImages.get(tile, hidden.get(cellKey(tile.x, tile.y)));
        ctx.drawImage(image, p.x, p.y, size, size);
      }
    }

    // ---- 汉字 ----
    ctx.font = font;
    if (paint) {
      const clip = { left: leftEdge, top: topEdge, right: rightEdge, bottom: bottomEdge };
      for (const { cell, index, length, center, shared, animationId } of paint.glyphs) {
        const anim = animationId === undefined ? undefined : prog.get(animationId);
        this.drawBoardGlyph(cell, index, length, center, 1, shared, anim, s, z, anim ? clip : undefined, 2 / dpr);
      }
      ctx.globalAlpha = 1;
      return;
    }
    const drawn = new Set<string>();
    for (const { line: l, cells } of drawLines) {
      const faded = sourceId === l.id;
      const pa = prog.get(l.id);
      cells.forEach((c, i) => {
        const k = c.key;
        if (hidden && !hidden.get(tileKey(c.x, c.y))?.has(k)) return;
        if (drawn.has(k)) return;
        const ids = store.grid.get(k)!.ids;
        const shared = ids.length > 1;
        // 被拿起的诗句：共享格仍由另一句正常绘制
        if (faded && shared) return;
        // 共享格若另一句没有动画，则按静态绘制，避免闪烁
        const anim = pa && !ids.some((id) => id !== l.id && !prog.has(id)) ? pa : undefined;
        drawn.add(k);
        const center = view.toScreen((c.x + 0.5) * CELL, (c.y + 0.5) * CELL);
        this.drawBoardGlyph(c, i, cells.length, center, faded ? 0.28 : 1, shared, anim, s, z);
      });
    }
    ctx.globalAlpha = 1;
  }

  private drawBoardGlyph(
    cell: IndexedLine["cells"][number], index: number, length: number, center: Point, alpha: number, shared: boolean,
    anim: AnimationProgress | undefined, s: number, z: number, clip?: PaintBounds, pad = 0,
  ) {
    const { ctx, view } = this;
    let p = center;
    let scale = 1;
    let bleed = 0;
    if (anim) {
      const { a, t } = anim;
      if (a.kind === "appear") {
        const total = DUR.appear + DUR.stagger * Math.min(12, length - 1);
        const lt = clamp01((t * total - index * DUR.stagger) / DUR.appear);
        alpha *= ease.outCubic(lt);
        scale = 1.45 - 0.45 * ease.outCubic(lt);
        bleed = 1 - lt;
      } else if (a.kind === "settle") {
        scale = 1.12 - 0.12 * ease.outBack(t);
        bleed = (1 - t) * 0.6;
      } else if (a.kind === "move" && a.from) {
        const total = DUR.move + 25 * M * 8;
        const lt = clamp01((t * total - Math.min(index, 8) * 25 * M) / DUR.move);
        const from = a.from[Math.min(index, a.from.length - 1)];
        const kk = ease.inOutCubic(lt);
        p = view.toScreen(lerp(from.x, (cell.x + 0.5) * CELL, kk), lerp(from.y, (cell.y + 0.5) * CELL, kk));
        scale = 1 + 0.18 * Math.sin(lt * Math.PI);
      }
    }
    if (p.x < -s || p.x > view.w + s || p.y < -s || p.y > view.h + s) return;
    if (clip && !this.glyphReachesDamage(cell.ch, p, s, z, scale, bleed, shared && !anim, clip, pad)) return;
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
    this.drawChar(cell.ch, p.x, p.y, s, scale);
  }

  private glyphReachesDamage(
    ch: string, { x, y }: Point, s: number, z: number, scale: number, bleed: number, shared: boolean,
    { left, top, right, bottom }: PaintBounds, pad: number,
  ) {
    const radius = Math.max(bleed > 0 ? s * 0.8 : 0, shared ? s * 0.44 + Math.max(1, 1.4 * z) / 2 : 0);
    return !(x + radius + pad < left || y + radius + pad < top || x - radius - pad > right || y - radius - pad > bottom) ||
      this.glyphReachesViewport(ch, x, y + s * 0.03 * scale, right, bottom, pad, left, top, scale);
  }

  private drawOrder(tileView: TileView, overview: boolean,
    prog: ReadonlyMap<string, AnimationProgress>, highlighted: ReadonlySet<string>, sourceId: string | undefined,
  ) {
    const { bounds } = tileView;
    if (!overview && !prog.size) return this.tiles.visibleLines(tileView);
    const visible = new Set(overview ? [] : this.tiles.visibleLines(tileView));
    if (overview) {
      for (const id of highlighted) {
        const entry = this.tiles.get(id);
        if (entry && intersects(entry.bounds, bounds)) visible.add(entry);
      }
      const source = sourceId && this.tiles.get(sourceId);
      if (source && intersects(source.bounds, bounds)) visible.add(source);
    }
    for (const id of prog.keys()) visible.add(this.tiles.get(id)!);
    return [...visible].sort((a, b) => a.order - b.order);
  }

  private drawStaticGlyphs(
    tileView: TileView, s: number, z: number, sourceId: string | undefined,
    right: number, bottom: number, edgePad: number, font: string,
  ) {
    const { ctx, view, store } = this;
    const { cam, w, h } = view;
    const midX = w / 2;
    const midY = h / 2;
    const baseline = s * 0.03;
    const glyphs = this.tiles.visibleGlyphs(tileView, store.grid, sourceId);
    // Measuring a one-off font size during a pinch costs more than letting Canvas clip.
    const clipText = this.lastGlyphZoom === z && document.fonts?.status !== "loading";
    this.lastGlyphZoom = z;
    if (clipText) this.setGlyphMetricsFont(font);
    ctx.fillStyle = COLORS.ink;
    ctx.strokeStyle = COLORS.share;
    const strokeWidth = Math.max(1, 1.4 * z);
    const radius = s * 0.44;
    const outerRadius = radius + strokeWidth / 2 + edgePad;
    ctx.lineWidth = strokeWidth;
    let faded = false;
    for (const glyph of glyphs) {
      const x = ((glyph.x + 0.5) * CELL - cam.x) * z + midX;
      const y = ((glyph.y + 0.5) * CELL - cam.y) * z + midY;
      if (x < -s || x > w + s || y < -s || y > h + s) continue;
      const circle = glyph.shared && x >= -outerRadius && x <= right + outerRadius &&
        y >= -outerRadius && y <= bottom + outerRadius;
      const textY = y + baseline;
      const text = !clipText || (x >= 0 && x <= right && textY >= 0 && textY <= bottom) ||
        this.glyphReachesViewport(glyph.ch, x, textY, right, bottom, edgePad);
      if (!circle && !text) continue;
      if (glyph.faded !== faded) {
        faded = glyph.faded;
        ctx.globalAlpha = faded ? 0.28 : 1;
      }
      if (circle) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (text) ctx.fillText(glyph.ch, x, textY);
    }
    if (faded) ctx.globalAlpha = 1;
  }

  private setGlyphMetricsFont(font: string) {
    if (font === this.glyphMetricsFont) return;
    this.glyphMetricsFont = font;
    this.glyphMetrics.clear();
  }

  private glyphReachesViewport(
    ch: string, x: number, y: number, right: number, bottom: number, pad: number, left = 0, top = 0, scale = 1,
  ) {
    const metrics = this.measureGlyph(ch);
    const { actualBoundingBoxLeft, actualBoundingBoxRight, actualBoundingBoxAscent, actualBoundingBoxDescent } = metrics;
    // Engines without ink bounds fall through to the original draw.
    return !(x + actualBoundingBoxRight * scale < left - pad || x - actualBoundingBoxLeft * scale > right + pad ||
      y + actualBoundingBoxDescent * scale < top - pad || y - actualBoundingBoxAscent * scale > bottom + pad);
  }

  private measureGlyph(ch: string) {
    let metrics = this.glyphMetrics.get(ch);
    if (!metrics) {
      metrics = this.ctx.measureText(ch);
      if (this.glyphMetrics.size < MAX_GLYPH_METRICS) this.glyphMetrics.set(ch, metrics);
    }
    return metrics;
  }

  private drawOverlays(now: number, dt: number, s: number, z: number, pending: Pending | null, emptyHold: Point | null, press: Press | null) {
    const { ctx, store, view, overlayDamage } = this;
    let animating = false;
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
      const lineWidth = 2 * (1 - t) + 0.5;
      ctx.lineWidth = lineWidth;
      const inset = 3 * z - ease.outCubic(t) * 16;
      const rect = view.rectOf(r.g);
      this.roundRect(rect.left + inset, rect.top + inset, rect.right - rect.left - inset * 2,
        rect.bottom - rect.top - inset * 2, s * 0.32);
      ctx.stroke();
      const pad = lineWidth / 2 - inset;
      overlayDamage.include(rect.left - pad, rect.top - pad, rect.right - rect.left + pad * 2, rect.bottom - rect.top + pad * 2);
    }
    this.cellRipples = this.cellRipples.filter((r) => now - r.start < DUR.cellRipple);
    for (const r of this.cellRipples) {
      const t = (now - r.start) / DUR.cellRipple;
      animating = true;
      if (t < 0) continue;
      const p = view.toScreen((r.x + 0.5) * CELL, (r.y + 0.5) * CELL);
      ctx.strokeStyle = `rgba(${COLORS.accent}, ${0.7 * (1 - t)})`;
      ctx.lineWidth = 2;
      const radius = s * (0.44 + 0.5 * ease.outCubic(t));
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      overlayDamage.circle(p.x, p.y, radius + 1);
    }

    // ---- 选中格标记（以此字接句的位置） ----
    if (store.selected && !pending) {
      const p = view.toScreen((store.selected.x + 0.5) * CELL, (store.selected.y + 0.5) * CELL);
      const radius = Math.max(2, s * 0.05);
      ctx.fillStyle = `rgba(${COLORS.accent}, 0.9)`;
      ctx.beginPath();
      ctx.arc(p.x, p.y + s * 0.42, radius, 0, Math.PI * 2);
      ctx.fill();
      overlayDamage.circle(p.x, p.y + s * 0.42, radius);
    }

    // ---- 长按进度环 ----
    if (press !== null) {
      animating = true;
      const el = now - press.since;
      if (el > RING_DELAY) {
        const t = clamp01((el - RING_DELAY) / (LONG_PRESS_MS - RING_DELAY));
        const { x, y } = press;
        ctx.strokeStyle = `rgba(${COLORS.accent}, 0.18)`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(x, y, 30, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(${COLORS.accent}, 0.85)`;
        ctx.beginPath();
        ctx.arc(x, y, 30, -Math.PI / 2, -Math.PI / 2 + t * Math.PI * 2);
        ctx.stroke();
        overlayDamage.circle(x, y, 32);
      }
    }
    if (emptyHold) {
      const p = view.toScreen(emptyHold.x * CELL, emptyHold.y * CELL);
      ctx.strokeStyle = `rgba(${COLORS.accent}, 0.9)`;
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      this.roundRect(p.x + 2, p.y + 2, s - 4, s - 4, s * 0.2);
      ctx.stroke();
      ctx.setLineDash([]);
      overlayDamage.include(p.x, p.y, s, s);
    }

    // ---- 他人正在拖动的影子块 ----
    if (this.drawPresences(now, dt, s, z)) animating = true;

    // ---- 待定块（活字） ----
    if (pending) {
      // The blur kernel and text ink extents are browser-specific.
      overlayDamage.includeSurface();
      if (this.drawPending(pending, now, dt, s)) animating = true;
    } else {
      this.pv.ref = null;
    }

    // ---- 冲突闪烁 ----
    if (store.flash && now < store.flash.until) {
      const t = (store.flash.until - now) / 1200;
      ctx.fillStyle = `rgba(200, 45, 35, ${0.4 * Math.abs(Math.sin(t * Math.PI * 3))})`;
      for (const c of store.flash.cells) {
        const p = view.toScreen(c.x * CELL, c.y * CELL);
        this.roundRect(p.x + 1, p.y + 1, s - 2, s - 2, s * 0.15);
        ctx.fill();
        overlayDamage.include(p.x, p.y, s, s);
      }
      animating = true;
    }

    // ---- 他人操作的署名 ----
    this.labels = this.labels.filter((l) => now - l.start < DUR.label);
    for (const l of this.labels) {
      const t = (now - l.start) / DUR.label;
      animating = true;
      overlayDamage.nextRegion();
      const r = view.rectOf(l.g);
      ctx.globalAlpha = t < 0.1 ? t / 0.1 : t > 0.7 ? (1 - t) / 0.3 : 1;
      this.label(l.text, r.left, r.top - 6 - 10 * ease.outCubic(Math.min(1, t * 3)), l.color);
      ctx.globalAlpha = 1;
    }

    return animating;
  }

  private drawGrid(s: number, bounds: Bounds, damage: PaintBounds | undefined, dpr: number) {
    const { ctx, view } = this;
    const pad = 2 / dpr + 0.5;
    // Keep shortened line ends outside the copied rectangle so caps cannot affect the output.
    const left = damage ? Math.max(0, damage.left / dpr - pad) : 0;
    const top = damage ? Math.max(0, damage.top / dpr - pad) : 0;
    const right = damage ? Math.min(view.w, damage.right / dpr + pad) : view.w;
    const bottom = damage ? Math.min(view.h, damage.bottom / dpr + pad) : view.h;
    if (s >= 18) {
      ctx.strokeStyle = COLORS.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = bounds.x0; x <= bounds.x1; x++) {
        const sx = Math.round(view.toScreen(x * CELL, 0).x) + 0.5;
        if (damage && (sx < left || sx > right)) continue;
        ctx.moveTo(sx, top);
        ctx.lineTo(sx, bottom);
      }
      for (let y = bounds.y0; y <= bounds.y1; y++) {
        const sy = Math.round(view.toScreen(0, y * CELL).y) + 0.5;
        if (damage && (sy < top || sy > bottom)) continue;
        ctx.moveTo(left, sy);
        ctx.lineTo(right, sy);
      }
      ctx.stroke();
    }
    const o = view.toScreen(0, 0);
    ctx.fillStyle = "rgba(181,65,44,0.35)";
    ctx.beginPath();
    ctx.arc(o.x, o.y, Math.max(2, 3 * this.view.cam.z), 0, Math.PI * 2);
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
    const trackDamage = this.baseFrame?.saved === true;
    let animating = false;
    const k = 1 - Math.exp(-dt / 90);
    for (const id of this.presVis.keys()) if (!store.presences.get(id)?.drag) this.presVis.delete(id);
    for (const [userId, pr] of store.presences) {
      const d = pr.drag;
      if (!d) continue;
      if (trackDamage) this.overlayDamage.nextRegion();
      let vis = this.presVis.get(userId);
      const tx = d.x * CELL;
      const ty = d.y * CELL;
      if (!vis || vis.text !== d.text || vis.o !== d.o) {
        vis = { x: tx, y: ty, text: d.text, o: d.o, chars: charsOf(d.text) };
        this.presVis.set(userId, vis);
      } else if (M === 0) {
        vis.x = tx;
        vis.y = ty;
      } else {
        vis.x += (tx - vis.x) * k;
        vis.y += (ty - vis.y) * k;
        if (Math.abs(tx - vis.x) + Math.abs(ty - vis.y) > 0.5) animating = true;
      }
      const color = `hsl(${hashHue(userId)}, 45%, 38%)`;
      const chars = vis.chars;
      const [dx, dy] = step(d.o);
      ctx.globalAlpha = 0.55;
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      this.capsuleWorld(vis.x, vis.y, chars.length, d.o, 2 * z, trackDamage);
      ctx.stroke();
      ctx.setLineDash([]);
      if (s >= 14) {
        ctx.fillStyle = COLORS.ink;
        const font = `${Math.round(s * 0.66)}px ${BOARD_FONT}`;
        ctx.font = font;
        if (trackDamage) this.setGlyphMetricsFont(font);
        chars.forEach((ch, i) => {
          const p = this.view.toScreen(vis!.x + (dx * i + 0.5) * CELL, vis!.y + (dy * i + 0.5) * CELL);
          this.drawChar(ch, p.x, p.y, s, 1);
          if (trackDamage) this.overlayDamage.text(p.x, p.y + s * 0.03, this.measureGlyph(ch));
        });
      }
      ctx.globalAlpha = 1;
      const p = this.view.toScreen(vis.x, vis.y);
      this.label(store.memberName(userId), p.x, p.y - 6, color);
    }
    return animating;
  }

  private drawPending(p: Pending, now: number, dt: number, s: number): boolean {
    const { ctx, store } = this;
    const pv = this.pv;
    const check = store.pendingCheck;
    const geometry = pv.geometry;
    if (!geometry || geometry.x !== p.x || geometry.y !== p.y || geometry.o !== p.o || geometry.text !== p.text) {
      pv.geometry = { x: p.x, y: p.y, o: p.o, text: p.text };
      pv.targets = cellsOf(p);
    }
    const targets = pv.targets;
    if (pv.check !== check) {
      pv.check = check;
      pv.conflicts = new Set(check?.conflicts.map((c) => cellKey(c.x, c.y)));
      pv.shares = new Set(check?.shares.map((c) => cellKey(c.x, c.y)));
    }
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
    const anchor = `${p.x},${p.y},${p.o}`;
    if (store.dragging && pv.lastCell && pv.lastCell !== anchor) haptic("tick");
    pv.lastCell = anchor;

    let shakeX = 0;
    const st = now - store.shakeAt;
    if (st >= 0 && st < DUR.shake) {
      const t = st / DUR.shake;
      shakeX = Math.sin(t * Math.PI * 7) * 9 * (1 - t);
      animating = true;
    }

    const submitting = p.status === "submit";
    const bad = !!check && !check.ok;
    const baseAlpha = submitting ? 0.55 + 0.2 * Math.sin(now / 160) : 1;
    if (submitting) animating = true;

    const lift = pv.lift;
    const font = `${Math.round(s * 0.66)}px ${BOARD_FONT}`;
    const shadowColor = `rgba(70, 40, 15, ${0.2 + 0.18 * lift})`;
    targets.forEach((c, i) => {
      const key = cellKey(c.x, c.y);
      const tile = pv.tiles[i];
      const sp = this.view.toScreen(tile.x, tile.y);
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
      const radius = s * 0.14 * scale;
      if (alpha === 0) return;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.shadowColor = shadowColor;
      ctx.shadowBlur = 4 + 14 * lift;
      ctx.shadowOffsetY = 2 + 8 * lift;
      const conflict = pv.conflicts.has(key);
      ctx.fillStyle = conflict ? "#f6dcd6" : pv.shares.has(key) ? COLORS.shareTile : COLORS.tile;
      this.roundRect(cx - half, cy - half, half * 2, half * 2, radius);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = alpha;
      if (conflict) {
        ctx.fillStyle = COLORS.conflict;
        this.roundRect(cx - half, cy - half, half * 2, half * 2, radius);
        ctx.fill();
        this.hatch(cx - half, cy - half, half * 2);
      }
      ctx.strokeStyle = bad ? COLORS.conflictEdge : "rgba(43,38,34,0.75)";
      ctx.lineWidth = bad ? 1.8 : 1.2;
      if (submitting) ctx.setLineDash([5, 3]);
      this.roundRect(cx - half, cy - half, half * 2, half * 2, radius);
      ctx.stroke();
      ctx.setLineDash([]);
      if (s >= 12) {
        ctx.fillStyle = conflict ? COLORS.conflictInk : COLORS.ink;
        ctx.font = font;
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
      const pt = this.view.toScreen((sh.x + 0.5) * CELL, (sh.y + 0.5) * CELL);
      ctx.strokeStyle = "rgba(63, 125, 88, 0.85)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pt.x + shakeX, pt.y - lift * 5, s * 0.5, 0, Math.PI * 2);
      ctx.stroke();
    }
    // A visually settled lift can still have a nonzero remainder on a later store redraw.
    pv.settledGrab = !animating && lift === liftTarget && now > pv.born ? p.grab : undefined;
    return animating;
  }

  private capsule(l: Geom, inset: number) {
    this.capsuleWorld(l.x * CELL, l.y * CELL, charsOf(l.text).length, l.o, inset);
  }

  private capsuleWorld(wx: number, wy: number, n: number, o: Orientation, inset: number, trackDamage = false) {
    const [dx, dy] = step(o);
    const ex = wx + dx * (n - 1) * CELL;
    const ey = wy + dy * (n - 1) * CELL;
    this.capsuleBox(Math.min(wx, ex), Math.min(wy, ey), Math.max(wx, ex) + CELL, Math.max(wy, ey) + CELL, inset, trackDamage);
  }

  private capsuleBox(x0: number, y0: number, x1: number, y1: number, inset: number, trackDamage: boolean) {
    const a = this.view.toScreen(x0, y0);
    const c = this.view.toScreen(x1, y1);
    const s = CELL * this.view.cam.z;
    this.roundRect(a.x + inset, a.y + inset, c.x - a.x - inset * 2, c.y - a.y - inset * 2, s * 0.32);
    if (trackDamage) {
      const pad = this.ctx.lineWidth / 2;
      this.overlayDamage.include(a.x - pad, a.y - pad, c.x - a.x + 2 * pad, c.y - a.y + 2 * pad);
    }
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
    ctx.font = LABEL_FONT;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const { width, bounds } = this.labelLayout(text);
    ctx.fillStyle = color;
    this.roundRect(x, y - 18, width, 20, 7);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.fillText(text, x + 6, y - 8);
    ctx.restore();
    if (bounds) {
      this.overlayDamage.include(x + bounds.left, y + bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    } else {
      this.overlayDamage.includeSurface();
    }
  }

  private labelLayout(text: string): LabelLayout {
    const cacheable = document.fonts?.status !== "loading";
    const cached = cacheable && this.labelLayouts.get(text);
    if (cached) return cached;
    const m = this.ctx.measureText(text);
    const width = m.width + 12;
    const left = Math.min(0, 6 - m.actualBoundingBoxLeft);
    const top = Math.min(-18, -8 - m.actualBoundingBoxAscent);
    const right = Math.max(width, 6 + m.actualBoundingBoxRight);
    const bottom = Math.max(2, -8 + m.actualBoundingBoxDescent);
    const bounds = [left, top, right, bottom].every(Number.isFinite) ? { left, top, right, bottom } : null;
    const layout = { width, bounds };
    if (cacheable && this.labelLayouts.size < MAX_LABEL_LAYOUTS) this.labelLayouts.set(text, layout);
    return layout;
  }
}
