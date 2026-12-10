import type { Line } from "../../shared/protocol";
import { cellKey, cellsOf, isReversed, MAX_LEN, step, type Grid } from "../../shared/rules";
import { hashHue } from "./appearance";

export const TILE_SIZE = 16;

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
  fill: string;
  stroke: string;
  arrow: { dx: number; dy: number; color: string } | null;
}

export interface TileCell {
  x: number;
  y: number;
  ch: string;
  key: string;
  ids: readonly string[];
}

export interface Tile {
  x: number;
  y: number;
  key: string;
  /** Every line with a cell inside the tile. */
  lines: Set<IndexedLine>;
  /** Unique across all tiles, so a recreated tile never matches an older cache entry. */
  version: number;
  anchored?: { version: number; lines: readonly IndexedLine[]; extent: Bounds };
  cells?: { version: number; items: readonly TileCell[] };
}

function tileCoordinate(cell: number) {
  return Math.floor(cell / TILE_SIZE) * TILE_SIZE;
}

let nextVersion = 1;

/** Spatial index of the board in fixed tiles. A line's band belongs to the tile of its top-left cell. */
export class BoardTiles {
  private source: ReadonlyMap<string, Line> | null = null;
  private entries = new Map<string, IndexedLine>();
  private tiles = new Map<string, Tile>();
  private order = 0;

  sync(lines: ReadonlyMap<string, Line>) {
    if (this.source === lines) return false;
    this.source = lines;
    this.entries.clear();
    this.tiles.clear();
    this.order = 0;
    for (const line of lines.values()) this.update(line);
    return true;
  }

  get(id: string) {
    return this.entries.get(id);
  }

  /** Whether the line has a cell inside the tile. */
  touches(tile: Tile, id: string) {
    const entry = this.entries.get(id);
    return !!entry && tile.lines.has(entry);
  }

  update(line: Line) {
    const previous = this.entries.get(line.id);
    if (previous) {
      for (const tile of this.covered(previous)) {
        tile.lines.delete(previous);
        tile.version = nextVersion++;
        if (tile.lines.size === 0) this.tiles.delete(tile.key);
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
    const hue = hashHue(line.authorId);
    const [dx, dy] = step(line.o);
    const entry: IndexedLine = {
      line, cells, bounds, order: previous?.order ?? this.order++,
      fill: `hsla(${hue}, 38%, 42%, 0.10)`,
      stroke: `hsla(${hue}, 38%, 40%, 0.28)`,
      arrow: isReversed(line.o) ? { dx, dy, color: `hsla(${hue}, 38%, 36%, 0.55)` } : null,
    };
    this.entries.set(line.id, entry);
    for (let y = tileCoordinate(bounds.y0); y <= bounds.y1; y += TILE_SIZE) {
      for (let x = tileCoordinate(bounds.x0); x <= bounds.x1; x += TILE_SIZE) {
        const key = cellKey(x, y);
        let tile = this.tiles.get(key);
        if (!tile) {
          tile = { x, y, key, lines: new Set(), version: 0 };
          this.tiles.set(key, tile);
        }
        tile.lines.add(entry);
        tile.version = nextVersion++;
      }
    }
  }

  private covered(entry: IndexedLine) {
    const tiles: Tile[] = [];
    const { bounds } = entry;
    for (let y = tileCoordinate(bounds.y0); y <= bounds.y1; y += TILE_SIZE) {
      for (let x = tileCoordinate(bounds.x0); x <= bounds.x1; x += TILE_SIZE) {
        const tile = this.tiles.get(cellKey(x, y));
        if (tile) tiles.push(tile);
      }
    }
    return tiles;
  }

  /** Tiles whose cells or requested bands can reach the cell range. */
  tilesNear(bounds: Bounds, includeBands = true) {
    const tiles: Tile[] = [];
    // A band extends at most MAX_LEN - 1 cells right of or below its anchor tile.
    const bandReach = includeBands ? MAX_LEN - 1 : 0;
    const x0 = tileCoordinate(bounds.x0 - bandReach);
    const y0 = tileCoordinate(bounds.y0 - bandReach);
    for (let y = y0; y <= bounds.y1; y += TILE_SIZE) {
      for (let x = x0; x <= bounds.x1; x += TILE_SIZE) {
        const tile = this.tiles.get(cellKey(x, y));
        if (tile && (!includeBands || intersects(this.anchored(tile).extent, bounds))) tiles.push(tile);
      }
    }
    return tiles;
  }

  /** Lines anchored in the tile in placement order, and the area covered by the tile and those lines. */
  anchored(tile: Tile) {
    if (tile.anchored?.version === tile.version) return tile.anchored;
    const extent = { x0: tile.x, y0: tile.y, x1: tile.x + TILE_SIZE - 1, y1: tile.y + TILE_SIZE - 1 };
    const lines: IndexedLine[] = [];
    for (const entry of tile.lines) {
      const { bounds } = entry;
      if (tileCoordinate(bounds.x0) !== tile.x || tileCoordinate(bounds.y0) !== tile.y) continue;
      lines.push(entry);
      extent.x1 = Math.max(extent.x1, bounds.x1);
      extent.y1 = Math.max(extent.y1, bounds.y1);
    }
    lines.sort((a, b) => a.order - b.order);
    return (tile.anchored = { version: tile.version, lines, extent });
  }

  /** Each occupied cell inside the tile once, with every line that shares it. */
  cells(tile: Tile, grid: Grid) {
    if (tile.cells?.version === tile.version) return tile.cells.items;
    const items: TileCell[] = [];
    const seen = new Set<string>();
    for (const { cells } of tile.lines) {
      for (const { x, y, ch, key } of cells) {
        if (x < tile.x || x >= tile.x + TILE_SIZE || y < tile.y || y >= tile.y + TILE_SIZE || seen.has(key)) continue;
        seen.add(key);
        items.push({ x, y, ch, key, ids: grid.get(key)!.ids });
      }
    }
    tile.cells = { version: tile.version, items };
    return items;
  }
}
