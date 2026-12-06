import type { Line } from "../../shared/protocol";
import { cellKey, cellsOf } from "../../shared/rules";

export const TILE_SIZE = 16;
const PIXELS_PER_CELL = 16;
const MAX_IMAGES = 64;
export const OVERVIEW_INK = "rgba(43,38,34,0.55)";

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function intersects(a: Bounds, b: Bounds) {
  return a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
}

export interface IndexedLine {
  line: Line;
  cells: Array<{ x: number; y: number; ch: string; key: string }>;
  bounds: Bounds;
  order: number;
}

export interface Tile {
  x: number;
  y: number;
  lines: Set<IndexedLine>;
  occupied: Set<number> | null;
}

function tileCoordinate(cell: number) {
  return Math.floor(cell / TILE_SIZE) * TILE_SIZE;
}

export function tileKey(x: number, y: number) {
  return cellKey(tileCoordinate(x), tileCoordinate(y));
}

function offsetInTile(tile: Tile, x: number, y: number) {
  return (y - tile.y) * TILE_SIZE + x - tile.x;
}

function occupiedCells(tile: Tile) {
  if (tile.occupied) return tile.occupied;
  const occupied = new Set<number>();
  for (const { cells } of tile.lines) {
    for (const { x, y } of cells) {
      if (x >= tile.x && x < tile.x + TILE_SIZE && y >= tile.y && y < tile.y + TILE_SIZE) {
        occupied.add(offsetInTile(tile, x, y));
      }
    }
  }
  tile.occupied = occupied;
  return occupied;
}

export class BoardTiles {
  private source: ReadonlyMap<string, Line> | null = null;
  private entries = new Map<string, IndexedLine>();
  private tiles = new Map<string, Tile>();
  // Cap cached overview bitmaps at 16 MiB of RGBA pixels.
  private images = new Map<Tile, { hidden: string; canvas: HTMLCanvasElement }>();
  private order = 0;

  sync(lines: ReadonlyMap<string, Line>) {
    if (this.source === lines) return false;
    this.source = lines;
    this.entries.clear();
    this.tiles.clear();
    this.images.clear();
    this.order = 0;
    for (const line of lines.values()) this.update(line);
    return true;
  }

  get(id: string) {
    return this.entries.get(id);
  }

  update(line: Line) {
    const previous = this.entries.get(line.id);
    if (previous) {
      for (const tile of this.query(previous.bounds)) {
        tile.lines.delete(previous);
        this.invalidate(tile);
        if (tile.lines.size === 0) this.tiles.delete(cellKey(tile.x, tile.y));
      }
      this.entries.delete(line.id);
    }
    if (line.deleted) return;

    const cells = cellsOf(line).map((cell) => ({ ...cell, key: cellKey(cell.x, cell.y) }));
    const first = cells[0];
    const last = cells[cells.length - 1];
    const bounds = {
      x0: Math.min(first.x, last.x),
      y0: Math.min(first.y, last.y),
      x1: Math.max(first.x, last.x),
      y1: Math.max(first.y, last.y),
    };
    const entry = { line, cells, bounds, order: previous?.order ?? this.order++ };
    this.entries.set(line.id, entry);
    for (let y = tileCoordinate(bounds.y0); y <= bounds.y1; y += TILE_SIZE) {
      for (let x = tileCoordinate(bounds.x0); x <= bounds.x1; x += TILE_SIZE) {
        const key = cellKey(x, y);
        let tile = this.tiles.get(key);
        if (!tile) {
          tile = { x, y, lines: new Set(), occupied: null };
          this.tiles.set(key, tile);
        }
        tile.lines.add(entry);
        this.invalidate(tile);
      }
    }
  }

  query(bounds: Bounds) {
    const tiles: Tile[] = [];
    for (let y = tileCoordinate(bounds.y0); y <= bounds.y1; y += TILE_SIZE) {
      for (let x = tileCoordinate(bounds.x0); x <= bounds.x1; x += TILE_SIZE) {
        const tile = this.tiles.get(cellKey(x, y));
        if (tile) tiles.push(tile);
      }
    }
    return tiles;
  }

  visibleLines(tiles: readonly Tile[], bounds: Bounds) {
    const lines = new Set<IndexedLine>();
    for (const tile of tiles) {
      for (const entry of tile.lines) {
        if (intersects(entry.bounds, bounds)) lines.add(entry);
      }
    }
    return lines;
  }

  hasDenseView(tiles: readonly Tile[], bounds: Bounds, limit: number) {
    let count = 0;
    for (const tile of tiles) {
      const occupied = occupiedCells(tile);
      if (tile.x >= bounds.x0 && tile.y >= bounds.y0 &&
          tile.x + TILE_SIZE - 1 <= bounds.x1 && tile.y + TILE_SIZE - 1 <= bounds.y1) {
        count += occupied.size;
      } else {
        for (const offset of occupied) {
          const x = tile.x + offset % TILE_SIZE;
          const y = tile.y + Math.floor(offset / TILE_SIZE);
          if (x >= bounds.x0 && x <= bounds.x1 && y >= bounds.y0 && y <= bounds.y1) count++;
        }
      }
      if (count > limit) return true;
    }
    return false;
  }

  image(tile: Tile, hiddenCells?: ReadonlySet<string>) {
    const cached = this.images.get(tile);
    const hidden = hiddenCells ? Array.from(hiddenCells).sort().join(";") : "";
    this.images.delete(tile);
    if (cached?.hidden === hidden) {
      this.images.set(tile, cached);
      return cached.canvas;
    }

    const canvas = cached?.canvas ?? document.createElement("canvas");
    canvas.width = canvas.height = TILE_SIZE * PIXELS_PER_CELL;
    const ctx = canvas.getContext("2d")!;
    const path = new Path2D();
    for (const offset of occupiedCells(tile)) {
      const x = offset % TILE_SIZE;
      const y = Math.floor(offset / TILE_SIZE);
      if (hiddenCells?.has(cellKey(tile.x + x, tile.y + y))) continue;
      path.rect((x + 0.2) * PIXELS_PER_CELL, (y + 0.2) * PIXELS_PER_CELL, 0.6 * PIXELS_PER_CELL, 0.6 * PIXELS_PER_CELL);
    }
    ctx.fillStyle = OVERVIEW_INK;
    ctx.fill(path);
    this.images.set(tile, { hidden, canvas });
    if (this.images.size > MAX_IMAGES) {
      const oldest = this.images.keys().next().value!;
      this.images.delete(oldest);
    }
    return canvas;
  }

  private invalidate(tile: Tile) {
    tile.occupied = null;
    this.images.delete(tile);
  }
}
