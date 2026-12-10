import { Container, Graphics, Sprite } from "pixi.js";
import type { Grid } from "../../shared/rules";
import { BoardTiles, intersects, TILE_SIZE, type Bounds, type IndexedLine, type Tile, type TileCell } from "./BoardTiles";
import { GlyphAtlas, type Glyph, type GlyphPage } from "./GlyphAtlas";
import type { PreparationBudget } from "./PreparationBudget";
import type { Point } from "./shapes";
import { CELL, COLORS } from "./style";

// Ink has no cross-cell z-order dependency. Smaller blocks avoid paying for
// high-resolution glyphs in the off-screen part of an anchored band tile.
const BLOCK_SIZE = TILE_SIZE / 4;
const BLOCKS_PER_AXIS = TILE_SIZE / BLOCK_SIZE;
const MAX_CACHED_TILES = 256;

interface InkDetail {
  root: Container;
  rings: Graphics;
  sprites: Sprite[];
  pages: ReadonlySet<GlyphPage>;
  glyphSize: number;
  fontScale: number;
  ringZoom: number;
}

interface InkBlock {
  bounds: Bounds;
  cells: TileCell[];
  crossings: TileCell[];
  overview?: Graphics;
  detail?: InkDetail;
}

interface TileDrawing {
  key: string;
  usedAt: number;
  cells: TileCell[];
  blocks: InkBlock[];
  overview?: Graphics;
  bands?: Container<Graphics>;
  bandKey?: string;
  bandZoom?: number;
}

interface ChunkFrame {
  cam: Point & { z: number };
  w: number;
  h: number;
  focus: Point;
  bounds: Bounds;
  overview: boolean;
  zooming: boolean;
  canPrepare: boolean;
  fontPx: number;
  glyphSize: number;
  inkKey(tile: Tile): string;
  bandKey(tile: Tile): string;
  include(cell: TileCell): boolean;
  drawBand(target: Graphics, entry: IndexedLine, z: number, ax: number, ay: number): void;
  special: ReadonlySet<string>;
}

interface Preparation {
  // Missing content precedes quality upgrades, then the nearest block wins.
  upgrade: boolean;
  distance: number;
  ink?: InkBlock;
  size?: number;
  run(budget: PreparationBudget): boolean;
}

/** Keeps coverage attached while the current camera's detail is prepared. */
export class BoardChunks {
  readonly bands = new Container({ isRenderGroup: true });
  readonly ink = new Container({ isRenderGroup: true });
  private readonly drawings = new Map<string, TileDrawing>();
  private origin: Point = { x: 0, y: 0 };
  private frame = 0;
  private continuing?: { ink: InkBlock; size: number };

  constructor(private readonly tiles: BoardTiles, private readonly atlas: GlyphAtlas) {}

  sync(frame: ChunkFrame, grid: Grid, budget: PreparationBudget) {
    const { cam, w, h, bounds, overview, zooming } = frame;
    const { z } = cam;
    // Keep GPU coordinates local even on boards placed far from the origin.
    const span = 32 * TILE_SIZE * CELL;
    if (Math.abs(cam.x - this.origin.x) > span || Math.abs(cam.y - this.origin.y) > span) {
      this.origin = { x: Math.round(cam.x / span) * span, y: Math.round(cam.y / span) * span };
    }
    for (const group of [this.bands, this.ink]) {
      group.position.set(w / 2 - (cam.x - this.origin.x) * z, h / 2 - (cam.y - this.origin.y) * z);
      group.scale.set(z);
    }

    const bandNodes: Container[] = [];
    const inkNodes: Container[] = [];
    const visible: Array<{ tile: Tile; drawing: TileDrawing; blocks: InkBlock[]; lines: readonly IndexedLine[] }> = [];
    const queue: Preparation[] = [];
    const fontScale = frame.fontPx / (z * frame.glyphSize);
    for (const tile of this.tiles.tilesNear(bounds, !overview)) {
      const key = frame.inkKey(tile);
      let drawing = this.drawings.get(tile.key);
      if (!drawing || drawing.key !== key) {
        drawing = this.updateDrawing(tile, key, frame, grid, drawing);
        this.drawings.set(tile.key, drawing);
      }
      drawing.usedAt = this.frame;
      if (overview) {
        drawing.overview ??= this.squares(drawing.cells, tile.x, tile.y);
        this.position(drawing.overview, tile.x, tile.y);
        inkNodes.push(drawing.overview);
        continue;
      }

      const blocks = drawing.blocks.filter((block) => intersects(block.bounds, bounds));
      const { lines, extent } = this.tiles.anchored(tile);
      visible.push({ tile, drawing, blocks, lines });
      const bandKey = frame.bandKey(tile);
      if (drawing.bandKey !== bandKey) {
        drawing.bands?.destroy({ children: true, context: true });
        drawing.bands = undefined;
        drawing.bandKey = bandKey;
      }
      if (lines.length && (!drawing.bands || (!zooming && drawing.bandZoom !== z))) {
        const target = drawing;
        queue.push({
          upgrade: !!target.bands, distance: this.distance(extent, frame.focus),
          run: (budget) => {
            if (!budget.take(lines.length * 4)) return false;
            const bands = target.bands ??= new Container<Graphics>();
            lines.forEach((entry, i) => {
              const band = bands.children[i] ?? bands.addChild(new Graphics());
              frame.drawBand(band.clear(), entry, z, -tile.x * CELL * z, -tile.y * CELL * z);
            });
            bands.scale.set(1 / z);
            target.bandZoom = z;
            return true;
          },
        });
      }
      for (const block of blocks) {
        const detail = block.detail;
        const valid = detail && this.atlas.retain(detail.pages);
        const sharp = detail && detail.glyphSize === frame.glyphSize && detail.fontScale === fontScale &&
          (!block.crossings.length || detail.ringZoom === z);
        if (valid && (zooming || sharp)) continue;
        let size = frame.glyphSize;
        if (!valid) {
          const preview = GlyphAtlas.previewSizeFor(size, block.cells.length);
          if (preview !== size && !block.cells.every((cell) => this.atlas.cached(cell.ch, size))) size = preview;
        }
        queue.push({ ink: block, size, upgrade: !!valid, distance: this.distance(block.bounds, frame.focus),
          run: (budget) => this.prepareInk(block, size, frame.fontPx / (z * size), z, !!valid, budget),
        });
      }
    }

    let pending = queue.length > 0;
    if (frame.canPrepare) {
      const continuing = this.continuing;
      const resumes = (job: Preparation) => continuing && job.ink === continuing.ink && job.size === continuing.size ? 1 : 0;
      queue.sort((a, b) => Number(a.upgrade) - Number(b.upgrade) || resumes(b) - resumes(a) || a.distance - b.distance);
      const blocked = queue.find(({ run }) => !run(budget));
      this.continuing = blocked?.ink && blocked.size !== undefined ? { ink: blocked.ink, size: blocked.size } : undefined;
      // A completed preview needs a second pass even when it was the last job.
      pending = !!blocked || (!zooming && queue.some((job) => job.size !== undefined && job.size !== frame.glyphSize));
    }
    for (const { tile, drawing, blocks, lines } of visible) {
      if (drawing.bands) {
        const bands = drawing.bands;
        // Keep the cached bands ready when lines enter or leave the animated layer.
        bands.children.forEach((band, i) => {
          band.visible = !frame.special.has(lines[i].line.id);
        });
        this.position(bands, tile.x, tile.y);
        bandNodes.push(bands);
      }
      for (const block of blocks) {
        const node = block.detail && this.atlas.retain(block.detail.pages) ? block.detail.root :
          (block.overview ??= this.squares(block.cells, block.bounds.x0, block.bounds.y0));
        this.position(node, block.bounds.x0, block.bounds.y0);
        inkNodes.push(node);
      }
    }
    this.setChildren(this.bands, bandNodes);
    this.setChildren(this.ink, inkNodes);
    this.evict();
    this.frame++;
    return pending;
  }

  destroy() {
    for (const drawing of this.drawings.values()) this.destroyDrawing(drawing);
    this.drawings.clear();
  }

  private updateDrawing(tile: Tile, key: string, frame: ChunkFrame, grid: Grid, previous?: TileDrawing): TileDrawing {
    const cells = this.tiles.cells(tile, grid).filter(frame.include);
    const members: TileCell[][] = [];
    for (const cell of cells) {
      const column = Math.floor((cell.x - tile.x) / BLOCK_SIZE);
      const row = Math.floor((cell.y - tile.y) / BLOCK_SIZE);
      (members[row * BLOCKS_PER_AXIS + column] ??= []).push(cell);
    }
    const blocks: InkBlock[] = [];
    const oldBlocks = new Map(previous?.blocks.map((block) => [`${block.bounds.x0},${block.bounds.y0}`, block]));
    members.forEach((cells, index) => {
      const x = tile.x + index % BLOCKS_PER_AXIS * BLOCK_SIZE;
      const y = tile.y + Math.floor(index / BLOCKS_PER_AXIS) * BLOCK_SIZE;
      const key = `${x},${y}`;
      const old = oldBlocks.get(key);
      if (old && cells.length === old.cells.length && cells.every((cell, i) => {
        const before = old.cells[i];
        return cell.x === before.x && cell.y === before.y && cell.ch === before.ch &&
          (cell.ids.length > 1) === (before.ids.length > 1);
      })) {
        blocks.push(old);
        oldBlocks.delete(key);
        return;
      }
      const bounds = { x0: x, y0: y, x1: x + BLOCK_SIZE - 1, y1: y + BLOCK_SIZE - 1 };
      blocks.push({ bounds, cells, crossings: cells.filter((cell) => cell.ids.length > 1) });
    });
    for (const block of oldBlocks.values()) this.destroyInk(block);
    previous?.overview?.destroy();
    return { key, cells, blocks, usedAt: this.frame, bands: previous?.bands, bandKey: previous?.bandKey, bandZoom: previous?.bandZoom };
  }

  private squares(cells: readonly TileCell[], x: number, y: number) {
    const marks = new Graphics();
    for (const cell of cells) marks.rect((cell.x - x + 0.2) * CELL, (cell.y - y + 0.2) * CELL, CELL * 0.6, CELL * 0.6);
    return marks.fill(COLORS.overviewInk);
  }

  private prepareInk(block: InkBlock, size: number, scale: number, z: number, valid: boolean, budget: PreparationBudget) {
    const { cells, bounds } = block;
    let detail = block.detail;
    let glyphs: Glyph[] | undefined;
    if (!valid || detail?.glyphSize !== size) {
      glyphs = [];
      for (const cell of cells) {
        const glyph = this.atlas.prepare(cell.ch, size, budget);
        if (!glyph) return false;
        glyphs.push(glyph);
      }
    }
    if (!budget.take(cells.length)) return false;
    if (!detail) {
      const root = new Container();
      const rings = root.addChild(new Graphics());
      const sprites = cells.map((cell) => {
        const sprite = new Sprite({ anchor: 0.5, tint: COLORS.ink });
        sprite.position.set((cell.x - bounds.x0 + 0.5) * CELL, (cell.y - bounds.y0 + 0.5) * CELL);
        return root.addChild(sprite);
      });
      detail = block.detail = { root, rings, sprites, pages: new Set(), glyphSize: 0, fontScale: 0, ringZoom: 0 };
    }
    if (glyphs) {
      for (let i = 0; i < glyphs.length; i++) detail.sprites[i].texture = glyphs[i].texture;
      detail.pages = new Set(glyphs.map((glyph) => glyph.page));
      detail.glyphSize = size;
    }
    if (detail.fontScale !== scale) {
      for (const sprite of detail.sprites) sprite.scale.set(scale);
      detail.fontScale = scale;
    }
    if (block.crossings.length && detail.ringZoom !== z) {
      // Tessellate at the intended screen radius and retain that drawing while zooming.
      const rings = detail.rings.clear();
      const s = CELL * z;
      for (const cell of block.crossings) {
        rings.circle((cell.x - bounds.x0 + 0.5) * s, (cell.y - bounds.y0 + 0.5) * s, s * 0.44);
      }
      rings.stroke({ color: COLORS.share, width: Math.max(1, 1.4 * z) });
      rings.scale.set(1 / z);
      detail.ringZoom = z;
    }
    return true;
  }

  private distance(bounds: Bounds, focus: Point) {
    const x = focus.x / CELL;
    const y = focus.y / CELL;
    const dx = Math.max(bounds.x0 - x, x - bounds.x1 - 1, 0);
    const dy = Math.max(bounds.y0 - y, y - bounds.y1 - 1, 0);
    return dx * dx + dy * dy;
  }

  private position(node: Container, x: number, y: number) {
    node.position.set(x * CELL - this.origin.x, y * CELL - this.origin.y);
  }

  private setChildren(group: Container, next: readonly Container[]) {
    if (group.children.length === next.length && next.every((node, index) => group.children[index] === node)) return;
    const wanted = new Set(next);
    for (const child of [...group.children]) if (!wanted.has(child)) group.removeChild(child);
    next.forEach((node, index) => {
      if (group.children[index] === node) return;
      if (node.parent === group) group.setChildIndex(node, index);
      else group.addChildAt(node, index);
    });
  }

  private evict() {
    if (this.drawings.size <= MAX_CACHED_TILES) return;
    const idle = [...this.drawings].filter(([, drawing]) => drawing.usedAt < this.frame);
    idle.sort(([, a], [, b]) => a.usedAt - b.usedAt);
    for (const [key, drawing] of idle) {
      this.destroyDrawing(drawing);
      this.drawings.delete(key);
      if (this.drawings.size <= MAX_CACHED_TILES) break;
    }
  }

  private destroyDrawing(drawing: TileDrawing) {
    drawing.overview?.destroy();
    drawing.bands?.destroy({ children: true, context: true });
    for (const block of drawing.blocks) this.destroyInk(block);
  }

  private destroyInk(block: InkBlock) {
    block.overview?.destroy();
    block.detail?.root.destroy({ children: true });
  }
}
