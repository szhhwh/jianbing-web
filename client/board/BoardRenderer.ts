import "pixi.js/filters";
import { autoDetectRenderer, Container, Graphics, ImageSource, Sprite, Texture, type Renderer } from "pixi.js";
import { cellKey, cellsOf, charsOf, lineBounds, step, type Orientation } from "../../shared/rules";
import { t } from "../../shared/i18n";
import type { Line } from "../../shared/protocol";
import type { LineEvent, Pending, RoomStore } from "../room/store";
import { clamp01, ease, haptic } from "../ui/motion";
import { hashHue } from "./appearance";
import { BoardTiles, intersects, type Bounds, type IndexedLine, type Tile, type TileCell } from "./BoardTiles";
import { GlyphAtlas } from "./GlyphAtlas";
import { Labels } from "./Labels";
import { Painter } from "./Painter";
import { arc, dashedRoundRect, hatch, roundRect, type BoardView, type Geom, type Point } from "./shapes";
import { CELL, COLORS, DUR, FONT_SCALE, GLYPH_SIZE, lerp, LONG_PRESS_MS, M, RING_DELAY } from "./style";

const CAMERA_QUIET_MS = 120;
const MAX_CHUNKS = 256;
const OVERVIEW_MAX_DPR = 1.5;

type Press = Point & { since: number };
type AnimationProgress = { a: LineAnim; t: number };
type PlacementCheck = RoomStore["pendingCheck"];

interface LineAnim {
  kind: "appear" | "settle" | "move";
  start: number;
  from?: Array<{ x: number; y: number }>;
  fromBounds?: Bounds;
}

/** Retained drawing of one tile: the bands anchored there and the glyphs inside it. */
interface Chunk {
  key: string;
  zoom: number;
  glyphSize: number;
  atlasId: number;
  bands: Graphics | null;
  glyphs: Container;
  marks: Graphics;
  sprites: Sprite[];
  usedAt: number;
}

/** The parts of a frame which decide what the cached tiles contain. */
interface FrameState {
  z: number;
  s: number;
  dpr: number;
  bounds: Bounds;
  prog: ReadonlyMap<string, AnimationProgress>;
  highlighted: ReadonlySet<string>;
  source: string | undefined;
  me: string | undefined;
  /** Lines drawn every frame instead of from the cached tiles. */
  special: ReadonlySet<string>;
  overview: boolean;
  fontPx: number;
  glyphSize: number;
}

const NO_ANIMATIONS: ReadonlyMap<string, AnimationProgress> = new Map();
const accent = (alpha: number) => ({ color: "#b5412c", alpha });

/** 每个字的格心（世界坐标） */
function charCenters(g: Geom) {
  return cellsOf(g).map((c) => ({ x: (c.x + 0.5) * CELL, y: (c.y + 0.5) * CELL }));
}

let bleed: Texture | undefined;

/** White radial falloff, tinted with ink for the bleed around a fresh glyph. */
function bleedTexture() {
  if (bleed) return bleed;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,0.9)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return (bleed = new Texture({ source: new ImageSource({ resource: canvas }) }));
}

export class BoardRenderer {
  private renderer: Renderer | null = null;
  private destroyed = false;
  private stage = new Container();
  private grid = new Graphics();
  private worldBands = new Container({ isRenderGroup: true });
  private under = new Painter();
  private worldGlyphs = new Container({ isRenderGroup: true });
  private over = new Painter();
  private atlas = new GlyphAtlas();
  private nameTags = new Labels();
  private tiles = new BoardTiles();
  private chunks = new Map<string, Chunk>();
  private shown: Chunk[] = [];
  private frame = 0;
  private lastCam = { x: CELL / 2, y: CELL / 2, z: 1 };
  private cameraQuietAt = 0;
  private cameraTimer: ReturnType<typeof setTimeout> | undefined;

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
  } = { ref: null, targets: [], conflicts: new Set(), shares: new Set(), tiles: [], born: 0, picked: false, lift: 0, lastCell: "" };
  private presVis = new Map<string, { x: number; y: number; text: string; o: Orientation; chars: string[] }>();

  constructor(
    private viewport: HTMLElement,
    private store: RoomStore,
    private view: BoardView,
    private requestRender: () => void,
  ) {
    this.stage.addChild(this.grid, this.worldBands, this.under.root, this.worldGlyphs, this.over.root);
    document.fonts?.addEventListener("loadingdone", this.invalidate);
    document.fonts?.addEventListener("loadingerror", this.invalidate);
    void this.init();
  }

  private async init() {
    const renderer = await autoDetectRenderer({
      width: Math.max(1, this.view.w),
      height: Math.max(1, this.view.h),
      resolution: Math.min(window.devicePixelRatio || 1, 3),
      antialias: true,
      background: COLORS.paper,
      autoDensity: false,
      // Pointer handling and accessibility stay with the board element.
      skipExtensionImports: true,
    });
    if (this.destroyed) {
      renderer.destroy({ removeView: true });
      return;
    }
    const canvas = renderer.canvas as HTMLCanvasElement;
    canvas.className = "board-canvas";
    canvas.addEventListener("webglcontextrestored", this.invalidate);
    this.viewport.append(canvas);
    this.renderer = renderer;
    this.requestRender();
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.cameraTimer);
    document.fonts?.removeEventListener("loadingdone", this.invalidate);
    document.fonts?.removeEventListener("loadingerror", this.invalidate);
    for (const chunk of this.chunks.values()) this.destroyChunk(chunk);
    this.chunks.clear();
    this.under.destroy();
    this.over.destroy();
    this.nameTags.destroy();
    this.atlas.clear();
    this.stage.destroy({ children: true });
    if (this.renderer) {
      (this.renderer.canvas as HTMLCanvasElement).removeEventListener("webglcontextrestored", this.invalidate);
      this.renderer.destroy({ removeView: true });
      this.renderer = null;
    }
  }

  /** Drop rasterized text when fonts change or the WebGL context is restored. */
  private invalidate = () => {
    this.atlas.clear();
    this.nameTags.clear();
    this.requestRender();
  };

  syncTiles() {
    if (!this.tiles.sync(this.store.lines)) return false;
    this.anims.clear();
    this.ghosts = [];
    this.ripples = [];
    this.cellRipples = [];
    this.labels = [];
    return true;
  }

  onLineEvent({ prev, next, settle, by }: LineEvent) {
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
        text: `${this.store.memberName(by)}${next.deleted ? t("board.deletedBy") : ""}`,
        g: next.deleted && prev ? prev : next,
        start: now,
        color: `hsl(${hashHue(by)}, 42%, 36%)`,
      });
    }
    this.requestRender();
  }

  /** Draw one frame and report whether an animation still needs the next one. */
  render(now: number, dt: number, dpr: number, held: Point | null, press: Press | null): boolean {
    const { store, view, renderer } = this;
    const { cam, w, h } = view;
    if (!renderer || w <= 0 || h <= 0) return false;
    const z = cam.z;
    const s = CELL * z;
    if (cam.x !== this.lastCam.x || cam.y !== this.lastCam.y || z !== this.lastCam.z) {
      this.lastCam = { ...cam };
      this.cameraQuietAt = now + CAMERA_QUIET_MS;
    }
    const moving = now < this.cameraQuietAt;
    const overview = s < GLYPH_SIZE;
    const targetDpr = overview ? Math.min(dpr, OVERVIEW_MAX_DPR) : dpr;
    // Keep an already reduced surface during panning. Delay reductions while zoom crosses the threshold.
    const resolution = overview && moving ? Math.min(dpr, Math.max(renderer.resolution, targetDpr)) : targetDpr;
    const { canvas } = renderer;
    if (renderer.resolution !== resolution ||
        canvas.width !== Math.round(w * resolution) || canvas.height !== Math.round(h * resolution)) {
      renderer.resize(w, h, resolution);
    }

    const tl = view.toWorld(0, 0);
    const br = view.toWorld(w, h);
    const bounds = {
      x0: Math.floor(tl.x / CELL) - 1,
      y0: Math.floor(tl.y / CELL) - 1,
      x1: Math.ceil(br.x / CELL) + 1,
      y1: Math.ceil(br.y / CELL) + 1,
    };
    const prog = this.lineProgress(now, bounds);
    this.ghosts = this.ghosts.filter((g) => now - g.start < DUR.ghost);
    const heldLines = held ? store.linesAt(held.x, held.y).map((l) => l.id) : [];
    const pending = store.pending;
    const emptyHold = held && heldLines.length === 0 ? held : null;
    const highlighted = new Set(heldLines);
    if (store.selected) highlighted.add(store.selected.lineId);
    const source = pending?.sourceId;
    const special = new Set([...prog.keys(), ...highlighted]);
    if (source) special.add(source);
    const fontPx = Math.round(s * FONT_SCALE);
    const frame: FrameState = {
      z, s, dpr: resolution, bounds, prog, highlighted, source, me: store.me?.userId, special,
      overview, fontPx, glyphSize: GlyphAtlas.sizeFor(Math.max(1, fontPx) * resolution),
    };

    const needsDetail = this.syncChunks(moving, frame);
    if ((needsDetail || resolution !== targetDpr) && this.cameraTimer === undefined) {
      this.cameraTimer = setTimeout(() => {
        this.cameraTimer = undefined;
        this.requestRender();
      }, this.cameraQuietAt - now);
    }
    this.drawGrid(frame);
    this.under.begin();
    this.drawSpecialBands(frame);
    this.drawGhosts(now, frame);
    this.under.end();
    this.over.begin();
    this.drawSpecialGlyphs(frame);
    const overlayAnimating = this.drawOverlays(now, dt, frame, pending, emptyHold, press);
    this.over.end();

    this.atlas.upload();
    renderer.render(this.stage);
    this.atlas.endFrame();
    this.nameTags.endFrame();
    this.frame++;
    return this.anims.size > 0 || this.ghosts.length > 0 || overlayAnimating;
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

  // ---------------- 静态分块 ----------------

  /** Show the cached drawing of every tile in view, rebuilding the ones whose contents changed. */
  private syncChunks(moving: boolean, frame: FrameState) {
    const { view } = this;
    const { cam, w, h } = view;
    const shown: Chunk[] = [];
    let needsDetail = false;
    for (const tile of this.tiles.tilesNear(frame.bounds, !frame.overview)) {
      const cacheKey = frame.overview ? `${tile.key}:overview` : tile.key;
      const key = this.chunkKey(tile, frame);
      let chunk = this.chunks.get(cacheKey);
      const ratio = chunk ? frame.z / chunk.zoom : 1;
      // While the camera moves, scale the cached drawing and rebuild it at the final zoom.
      const reusable = chunk && chunk.key === key &&
        (frame.overview || (
          (chunk.zoom === frame.z || (moving && ratio > 0.6 && ratio < 1.6)) &&
          this.atlas.retain(chunk.glyphSize, chunk.atlasId)
        ));
      if (!chunk) {
        chunk = this.createChunk(frame.overview);
        this.chunks.set(cacheKey, chunk);
      }
      if (!reusable) this.buildChunk(chunk, tile, key, frame);
      else if (!frame.overview && chunk.zoom !== frame.z) needsDetail = true;
      chunk.usedAt = this.frame;
      const k = frame.z / chunk.zoom;
      const x = tile.x * CELL * frame.z + w / 2 - cam.x * frame.z;
      const y = tile.y * CELL * frame.z + h / 2 - cam.y * frame.z;
      chunk.bands?.position.set(x, y);
      chunk.bands?.scale.set(k);
      chunk.glyphs.position.set(x, y);
      chunk.glyphs.scale.set(k);
      shown.push(chunk);
    }

    const same = shown.length === this.shown.length && shown.every((chunk, i) => chunk === this.shown[i]);
    if (!same) {
      this.worldBands.removeChildren();
      this.worldGlyphs.removeChildren();
      for (const chunk of shown) {
        if (chunk.bands) this.worldBands.addChild(chunk.bands);
        this.worldGlyphs.addChild(chunk.glyphs);
      }
      this.shown = shown;
    }
    if (this.chunks.size > MAX_CHUNKS) {
      for (const [key, chunk] of this.chunks) {
        if (chunk.usedAt === this.frame) continue;
        this.destroyChunk(chunk);
        this.chunks.delete(key);
        if (this.chunks.size <= MAX_CHUNKS) break;
      }
    }
    return needsDetail;
  }

  /** Everything besides the zoom which decides the cached drawing of a tile. */
  private chunkKey(tile: Tile, frame: FrameState) {
    let key = `${tile.version}|${frame.me}`;
    for (const id of frame.special) {
      if (!this.tiles.touches(tile, id)) continue;
      key += `|${id}:${frame.prog.has(id) ? "p" : ""}${frame.highlighted.has(id) ? "h" : ""}${frame.source === id ? "s" : ""}`;
    }
    return key;
  }

  private createChunk(overview: boolean): Chunk {
    const glyphs = new Container();
    const marks = new Graphics();
    glyphs.addChild(marks);
    const bands = overview ? null : new Graphics();
    return { key: "", zoom: 0, glyphSize: 0, atlasId: 0, bands, glyphs, marks, sprites: [], usedAt: 0 };
  }

  private destroyChunk(chunk: Chunk) {
    chunk.bands?.destroy();
    chunk.glyphs.destroy({ children: true });
  }

  private buildChunk(chunk: Chunk, tile: Tile, key: string, frame: FrameState) {
    const { overview, prog, source, special } = frame;
    // Overview squares scale exactly with the camera, so keep their geometry at world scale.
    const z = overview ? 1 : frame.z;
    const s = CELL * z;
    chunk.key = key;
    chunk.zoom = z;
    chunk.glyphSize = frame.glyphSize;
    chunk.atlasId = overview ? 0 : this.atlas.id(frame.glyphSize);
    // Local coordinates are screen pixels at the build zoom, relative to the tile's corner.
    const ax = -tile.x * CELL * z;
    const ay = -tile.y * CELL * z;

    const bands = chunk.bands;
    if (bands) {
      bands.clear();
      for (const entry of this.tiles.anchored(tile).lines) {
        if (special.has(entry.line.id)) continue;
        this.drawBand(bands, null, entry, z, ax, ay, 1, false, frame.me);
      }
    }

    const marks = chunk.marks;
    marks.clear();
    let used = 0;
    const ringWidth = Math.max(1, 1.4 * z);
    let rings = false;
    let squares = false;
    for (const cell of this.tiles.cells(tile, this.store.grid)) {
      if (!this.isStaticCell(cell, prog, source)) continue;
      const x = (cell.x + 0.5) * CELL * z + ax;
      const y = (cell.y + 0.5) * CELL * z + ay;
      if (overview) {
        marks.rect(x - s * 0.3, y - s * 0.3, s * 0.6, s * 0.6);
        squares = true;
        continue;
      }
      if (cell.ids.length > 1) {
        marks.circle(x, y, s * 0.44);
        rings = true;
      }
      let sprite = chunk.sprites[used];
      if (!sprite) {
        sprite = new Sprite();
        sprite.anchor.set(0.5);
        sprite.tint = COLORS.ink;
        chunk.sprites.push(sprite);
        chunk.glyphs.addChild(sprite);
      }
      used++;
      sprite.texture = this.atlas.glyph(cell.ch, frame.glyphSize);
      sprite.position.set(x, y);
      sprite.scale.set(frame.fontPx / frame.glyphSize);
      sprite.visible = true;
    }
    if (rings) marks.stroke({ color: COLORS.share, width: ringWidth });
    if (squares) marks.fill(COLORS.overviewInk);
    for (let i = used; i < chunk.sprites.length; i++) chunk.sprites[i].visible = false;
  }

  /** Whether the cached tile draws the cell; animated and faded cells are drawn every frame. */
  private isStaticCell(cell: TileCell, prog: ReadonlyMap<string, AnimationProgress>, source: string | undefined) {
    if (cell.ids.length === 1 && cell.ids[0] === source) return false;
    return !prog.size || !cell.ids.every((id) => prog.has(id));
  }

  /** 诗句底色胶囊. Screen position = world × z + (ax, ay). */
  private drawBand(
    g: Graphics, glow: Graphics | null, entry: IndexedLine, z: number, ax: number, ay: number,
    alpha: number, hi: boolean, me: string | undefined,
  ) {
    const { line: l, bounds: box, fill, stroke, arrow } = entry;
    const s = CELL * z;
    const inset = 3 * z;
    const left = box.x0 * CELL * z + ax;
    const top = box.y0 * CELL * z + ay;
    const right = (box.x1 + 1) * CELL * z + ax;
    const bottom = (box.y1 + 1) * CELL * z + ay;
    const mine = l.authorId === me;
    const lineFill = hi ? "rgba(181, 65, 44, 0.16)" : mine ? COLORS.mine : fill;
    const shape = (target: Graphics) =>
      roundRect(target, left + inset, top + inset, right - left - inset * 2, bottom - top - inset * 2, s * 0.32);
    if (shape(g)) {
      g.fill({ color: lineFill, alpha });
      if (hi) {
        if (glow && shape(glow)) glow.stroke({ ...accent(0.45 * 0.9 * alpha), width: 2 });
        g.stroke({ ...accent(0.9 * alpha), width: 2 });
      } else {
        g.stroke({ color: mine ? COLORS.mineEdge : stroke, alpha, width: 1 });
      }
    }
    // 反向排布：在首字外侧画一个小箭头，提示阅读方向
    if (arrow && s >= 16) {
      const { dx, dy } = arrow;
      const cx = (l.x + 0.5) * CELL * z + ax;
      const cy = (l.y + 0.5) * CELL * z + ay;
      const tip = { x: cx - dx * s * 0.355, y: cy - dy * s * 0.355 };
      const len = s * 0.1;
      g.poly([
        tip.x, tip.y,
        tip.x - dx * len - dy * len, tip.y - dy * len - dx * len,
        tip.x - dx * len + dy * len, tip.y - dy * len + dx * len,
      ]);
      g.fill(hi ? accent(0.9 * alpha) : { color: arrow.color, alpha });
    }
  }

  // ---------------- 逐帧绘制 ----------------

  private get offset() {
    const { cam, w, h } = this.view;
    return { ax: w / 2 - cam.x * cam.z, ay: h / 2 - cam.y * cam.z };
  }

  private drawGrid({ s }: FrameState) {
    const { view, grid: g } = this;
    const { w, h } = view;
    g.clear();
    if (s >= 18) {
      const tl = view.toWorld(0, 0);
      const br = view.toWorld(w, h);
      for (let x = Math.floor(tl.x / CELL) - 1; x <= Math.ceil(br.x / CELL) + 1; x++) {
        const sx = Math.round(view.toScreen(x * CELL, 0).x) + 0.5;
        g.moveTo(sx, 0).lineTo(sx, h);
      }
      for (let y = Math.floor(tl.y / CELL) - 1; y <= Math.ceil(br.y / CELL) + 1; y++) {
        const sy = Math.round(view.toScreen(0, y * CELL).y) + 0.5;
        g.moveTo(0, sy).lineTo(w, sy);
      }
      g.stroke({ color: COLORS.grid, width: 1 });
    }
    const o = view.toScreen(0, 0);
    g.circle(o.x, o.y, Math.max(2, 3 * view.cam.z)).fill(COLORS.origin);
  }

  /** Lines drawn every frame, in placement order. */
  private specialLines({ special, bounds, prog }: FrameState) {
    const lines: IndexedLine[] = [];
    for (const id of special) {
      const entry = this.tiles.get(id);
      // An animated line is already limited to motion which reaches the view.
      if (entry && (prog.has(id) || intersects(entry.bounds, bounds))) lines.push(entry);
    }
    return lines.sort((a, b) => a.order - b.order);
  }

  private drawSpecialBands(frame: FrameState) {
    const { z, prog, highlighted, source, me } = frame;
    const { ax, ay } = this.offset;
    for (const entry of this.specialLines(frame)) {
      const id = entry.line.id;
      const hi = highlighted.has(id);
      const pa = prog.get(id);
      let alpha = source === id ? 0.22 : 1;
      if (pa?.a.kind === "appear") alpha *= ease.outCubic(clamp01(pa.t * 2));
      if (pa?.a.kind === "move") alpha *= ease.outCubic(clamp01((pa.t - 0.3) / 0.7));
      if (alpha <= 0) continue;
      const glow = hi ? this.under.shadow(12) : null;
      this.drawBand(this.under.g(), glow, entry, z, ax, ay, alpha, hi, me);
    }
  }

  /** 删除中的诗句（淡出） */
  private drawGhosts(now: number, frame: FrameState) {
    const { z, s, fontPx, dpr } = frame;
    for (const ghost of this.ghosts) {
      const t = clamp01((now - ghost.start) / DUR.ghost);
      const alpha = (1 - t) * 0.9;
      const g = this.under.g();
      this.capsule(g, ghost.line, 3 * z + t * 6 * z);
      g.fill({ color: COLORS.ghost, alpha });
      if (s < GLYPH_SIZE) continue;
      const scale = 1 - 0.35 * ease.outCubic(t);
      for (const c of cellsOf(ghost.line)) {
        if (this.store.grid.has(cellKey(c.x, c.y))) continue;
        const p = this.view.toScreen((c.x + 0.5) * CELL, (c.y + 0.5) * CELL);
        this.glyph(this.under, c.ch, p.x, p.y - 8 * t * z, fontPx * scale, dpr, COLORS.ink, alpha);
      }
    }
  }

  /** A glyph sprite centered on the cell center at the given font size in CSS pixels. */
  private glyph(painter: Painter, ch: string, x: number, y: number, fontPx: number, dpr: number, tint: string, alpha: number) {
    const size = GlyphAtlas.sizeFor(fontPx * dpr);
    painter.sprite(this.atlas.glyph(ch, size), x, y, fontPx / size, tint, alpha);
  }

  /** 汉字 which the cached tiles leave out: animated cells and the faded cells of a picked-up line. */
  private drawSpecialGlyphs(frame: FrameState) {
    const { prog, source, s, z, fontPx, dpr } = frame;
    const { view, store } = this;
    const drawn = new Set<string>();
    for (const { line, cells } of this.specialLines(frame)) {
      const faded = source === line.id;
      const pa = prog.get(line.id);
      cells.forEach((c, i) => {
        if (drawn.has(c.key)) return;
        const ids = store.grid.get(c.key)!.ids;
        const shared = ids.length > 1;
        // 被拿起的诗句：共享格仍由另一句正常绘制
        if (faded && shared) return;
        drawn.add(c.key);
        // 共享格若另一句没有动画，则由静态分块绘制，避免闪烁
        const anim = pa && !ids.some((id) => id !== line.id && !prog.has(id)) ? pa : undefined;
        if (!anim && !faded) return;
        let p = view.toScreen((c.x + 0.5) * CELL, (c.y + 0.5) * CELL);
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
            p = view.toScreen(lerp(from.x, (c.x + 0.5) * CELL, kk), lerp(from.y, (c.y + 0.5) * CELL, kk));
            scale = 1 + 0.18 * Math.sin(lt * Math.PI);
          }
        }
        if (p.x < -s || p.x > view.w + s || p.y < -s || p.y > view.h + s) return;
        if (s < GLYPH_SIZE) {
          this.over.g().rect(p.x - s * 0.3, p.y - s * 0.3, s * 0.6, s * 0.6).fill({ color: COLORS.overviewInk, alpha });
          return;
        }
        if (bleed > 0) {
          // 墨晕
          const r = s * (0.25 + 0.55 * (1 - bleed));
          this.over.sprite(bleedTexture(), p.x, p.y, (r * 2) / 128, COLORS.ink, 0.22 * bleed);
        }
        if (shared && !anim) {
          this.over.g().circle(p.x, p.y, s * 0.44).stroke({ color: COLORS.share, alpha, width: Math.max(1, 1.4 * z) });
        }
        this.glyph(this.over, c.ch, p.x, p.y, fontPx * scale, dpr, COLORS.ink, alpha);
      });
    }
  }

  private drawOverlays(now: number, dt: number, frame: FrameState, pending: Pending | null, emptyHold: Point | null, press: Press | null) {
    const { store, view, over } = this;
    const { s, z } = frame;
    let animating = false;
    // ---- 落定涟漪 ----
    this.ripples = this.ripples.filter((r) => now - r.start < DUR.ripple);
    for (const r of this.ripples) {
      animating = true;
      const t = (now - r.start) / DUR.ripple;
      if (t < 0) continue;
      const inset = 3 * z - ease.outCubic(t) * 16;
      const rect = view.rectOf(r.g);
      const g = over.g();
      if (roundRect(g, rect.left + inset, rect.top + inset, rect.right - rect.left - inset * 2,
        rect.bottom - rect.top - inset * 2, s * 0.32)) {
        g.stroke({ ...accent(0.55 * (1 - t)), width: 2 * (1 - t) + 0.5 });
      }
    }
    this.cellRipples = this.cellRipples.filter((r) => now - r.start < DUR.cellRipple);
    for (const r of this.cellRipples) {
      animating = true;
      const t = (now - r.start) / DUR.cellRipple;
      if (t < 0) continue;
      const p = view.toScreen((r.x + 0.5) * CELL, (r.y + 0.5) * CELL);
      over.g().circle(p.x, p.y, s * (0.44 + 0.5 * ease.outCubic(t))).stroke({ ...accent(0.7 * (1 - t)), width: 2 });
    }

    // ---- 选中格标记（以此字接句的位置） ----
    if (store.selected && !pending) {
      const p = view.toScreen((store.selected.x + 0.5) * CELL, (store.selected.y + 0.5) * CELL);
      over.g().circle(p.x, p.y + s * 0.42, Math.max(2, s * 0.05)).fill(accent(0.9));
    }

    // ---- 长按进度环 ----
    if (press !== null) {
      animating = true;
      const el = now - press.since;
      if (el > RING_DELAY) {
        const t = clamp01((el - RING_DELAY) / (LONG_PRESS_MS - RING_DELAY));
        const { x, y } = press;
        const g = over.g();
        g.circle(x, y, 30).stroke({ ...accent(0.18), width: 4 });
        if (t > 0) {
          arc(g, x, y, 30, -Math.PI / 2, -Math.PI / 2 + t * Math.PI * 2);
          g.stroke({ ...accent(0.85), width: 4 });
        }
      }
    }
    if (emptyHold) {
      const p = view.toScreen(emptyHold.x * CELL, emptyHold.y * CELL);
      const g = over.g();
      if (dashedRoundRect(g, p.x + 2, p.y + 2, s - 4, s - 4, s * 0.2, 5, 4)) g.stroke({ ...accent(0.9), width: 2 });
    }

    // ---- 他人正在拖动的影子块 ----
    if (this.drawPresences(dt, frame)) animating = true;

    // ---- 待定块（活字） ----
    if (pending) {
      if (this.drawPending(pending, now, dt, frame)) animating = true;
    } else {
      this.pv.ref = null;
    }

    // ---- 冲突闪烁 ----
    if (store.flash && now < store.flash.until) {
      const t = (store.flash.until - now) / 1200;
      const g = over.g();
      for (const c of store.flash.cells) {
        const p = view.toScreen(c.x * CELL, c.y * CELL);
        roundRect(g, p.x + 1, p.y + 1, s - 2, s - 2, s * 0.15);
      }
      g.fill({ color: "#c82d23", alpha: 0.4 * Math.abs(Math.sin(t * Math.PI * 3)) });
      animating = true;
    }

    // ---- 他人操作的署名 ----
    this.labels = this.labels.filter((l) => now - l.start < DUR.label);
    for (const l of this.labels) {
      animating = true;
      const t = (now - l.start) / DUR.label;
      const r = view.rectOf(l.g);
      const alpha = t < 0.1 ? t / 0.1 : t > 0.7 ? (1 - t) / 0.3 : 1;
      this.nameTag(l.text, r.left, r.top - 6 - 10 * ease.outCubic(Math.min(1, t * 3)), l.color, alpha, frame.dpr);
    }

    return animating;
  }

  private nameTag(text: string, x: number, y: number, color: string, alpha: number, dpr: number) {
    const tag = this.nameTags.get(text, color, dpr);
    tag.position.set(x, y);
    tag.alpha = alpha;
    this.over.add(tag);
  }

  private drawPresences(dt: number, frame: FrameState): boolean {
    const { store, view, over } = this;
    const { s, z, fontPx, dpr } = frame;
    let animating = false;
    const k = 1 - Math.exp(-dt / 90);
    for (const id of this.presVis.keys()) if (!store.presences.get(id)?.drag) this.presVis.delete(id);
    for (const [userId, pr] of store.presences) {
      const d = pr.drag;
      if (!d) continue;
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
      const [dx, dy] = step(d.o);
      const g = over.g();
      if (this.capsuleWorld(g, vis.x, vis.y, vis.chars.length, d.o, 2 * z, [5, 4])) {
        g.stroke({ color, alpha: 0.55, width: 1.5 });
      }
      if (s >= 14) {
        vis.chars.forEach((ch, i) => {
          const p = view.toScreen(vis!.x + (dx * i + 0.5) * CELL, vis!.y + (dy * i + 0.5) * CELL);
          this.glyph(over, ch, p.x, p.y, fontPx, dpr, COLORS.ink, 0.55);
        });
      }
      const p = view.toScreen(vis.x, vis.y);
      this.nameTag(store.memberName(userId), p.x, p.y - 6, color, 1, dpr);
    }
    return animating;
  }

  private drawPending(p: Pending, now: number, dt: number, frame: FrameState): boolean {
    const { store, view, over } = this;
    const { s, fontPx, dpr } = frame;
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
    else pv.lift = liftTarget;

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
    const shadowAlpha = 0.2 + 0.18 * lift;
    const shadowOffset = 2 + 8 * lift;
    // One blurred layer under every tile keeps the cost of the shadow independent of the line length.
    const shadow = over.shadow(4 + 14 * lift);
    targets.forEach((c, i) => {
      const key = cellKey(c.x, c.y);
      const tile = pv.tiles[i];
      const sp = view.toScreen(tile.x, tile.y);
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
      if (alpha <= 0) return;
      const scale = (1 + 0.07 * lift) * born;
      const half = s * 0.465 * scale;
      const radius = s * 0.14 * scale;
      const x = cx - half;
      const y = cy - half;
      const size = half * 2;
      const conflict = pv.conflicts.has(key);

      if (roundRect(shadow, x, y + shadowOffset, size, size, radius)) {
        shadow.fill({ color: "#46280f", alpha: shadowAlpha * alpha });
      }
      const g = over.g();
      if (!roundRect(g, x, y, size, size, radius)) return;
      g.fill({ color: conflict ? COLORS.conflictTile : pv.shares.has(key) ? COLORS.shareTile : COLORS.tile, alpha });
      if (conflict) {
        // A fill consumes the path, so the translucent overlay needs its own.
        roundRect(g, x, y, size, size, radius);
        g.fill({ color: COLORS.conflict, alpha });
        hatch(g, x, y, size);
        g.stroke({ color: COLORS.conflictHatch, alpha, width: 1.5 });
      }
      const edge = { color: bad ? COLORS.conflictEdge : COLORS.tileEdge, alpha, width: bad ? 1.8 : 1.2 };
      if (submitting) {
        dashedRoundRect(g, x, y, size, size, radius, 5, 3);
        g.stroke(edge);
      } else {
        roundRect(g, x, y, size, size, radius);
        g.stroke(edge);
      }
      if (s >= 12) this.glyph(over, c.ch, cx, cy, fontPx * scale, dpr, conflict ? COLORS.conflictInk : COLORS.ink, alpha);
      if (i === p.grab && targets.length > 1) {
        over.g().circle(x + s * 0.13, y + s * 0.13, Math.max(2, s * 0.05)).fill(accent(0.85 * alpha));
      }
    });

    // 共享交叉格的连接提示
    const shares = check?.shares ?? [];
    if (shares.length) {
      const g = over.g();
      for (const sh of shares) {
        const pt = view.toScreen((sh.x + 0.5) * CELL, (sh.y + 0.5) * CELL);
        g.circle(pt.x + shakeX, pt.y - lift * 5, s * 0.5);
      }
      g.stroke({ color: COLORS.shareRing, width: 2 });
    }
    return animating;
  }

  private capsule(g: Graphics, l: Geom, inset: number) {
    return this.capsuleWorld(g, l.x * CELL, l.y * CELL, charsOf(l.text).length, l.o, inset);
  }

  private capsuleWorld(g: Graphics, wx: number, wy: number, n: number, o: Orientation, inset: number, dash?: [number, number]) {
    const [dx, dy] = step(o);
    const ex = wx + dx * (n - 1) * CELL;
    const ey = wy + dy * (n - 1) * CELL;
    const a = this.view.toScreen(Math.min(wx, ex), Math.min(wy, ey));
    const c = this.view.toScreen(Math.max(wx, ex) + CELL, Math.max(wy, ey) + CELL);
    const r = CELL * this.view.cam.z * 0.32;
    const x = a.x + inset;
    const y = a.y + inset;
    const w = c.x - a.x - inset * 2;
    const h = c.y - a.y - inset * 2;
    return dash ? dashedRoundRect(g, x, y, w, h, r, dash[0], dash[1]) : roundRect(g, x, y, w, h, r);
  }
}
