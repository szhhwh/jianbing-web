import type { Line } from "../../shared/protocol";
import { cellKey, cellsOf, isReversed, step, type Grid } from "../../shared/rules";
import { hashHue } from "./appearance";

export const TILE_SIZE = 16;
const DENSE_CELL_COUNT = 1000;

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

export interface Tile {
  x: number;
  y: number;
  lines: Set<IndexedLine>;
  occupied: Set<number> | null;
}

export interface TileView {
  bounds: Bounds;
  coverage: TileCoverage;
  lines?: readonly IndexedLine[];
  glyphs?: { source?: string; items: readonly StaticGlyph[] };
  dense?: boolean;
}

interface TileCoverage {
  bounds: Bounds;
  tiles: readonly Tile[];
  lines?: readonly IndexedLine[];
  glyphs?: TileView["glyphs"];
}

interface StaticGlyph {
  x: number;
  y: number;
  ch: string;
  shared: boolean;
  faded: boolean;
}

function tileCoordinate(cell: number) {
  return Math.floor(cell / TILE_SIZE) * TILE_SIZE;
}

function sameBounds(a: Bounds, b: Bounds) {
  return a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;
}

export function tileKey(x: number, y: number) {
  return cellKey(tileCoordinate(x), tileCoordinate(y));
}

function offsetInTile(tile: Tile, x: number, y: number) {
  return (y - tile.y) * TILE_SIZE + x - tile.x;
}

export function occupiedCells(tile: Tile): ReadonlySet<number> {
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
  private lastCoverage: TileCoverage | undefined;
  private lastView: TileView | undefined;
  private order = 0;

  sync(lines: ReadonlyMap<string, Line>) {
    if (this.source === lines) return false;
    this.source = lines;
    this.entries.clear();
    this.tiles.clear();
    this.lastCoverage = undefined;
    this.lastView = undefined;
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
      this.invalidateCoverage(previous.bounds);
      for (const tile of this.query(previous.bounds)) {
        tile.lines.delete(previous);
        tile.occupied = null;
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
    this.invalidateCoverage(bounds);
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
          tile = { x, y, lines: new Set(), occupied: null };
          this.tiles.set(key, tile);
        }
        tile.lines.add(entry);
        tile.occupied = null;
      }
    }
  }

  view(bounds: Bounds): TileView {
    const last = this.lastView;
    if (last && sameBounds(last.bounds, bounds)) return last;
    const tileBounds = {
      x0: tileCoordinate(bounds.x0), y0: tileCoordinate(bounds.y0),
      x1: tileCoordinate(bounds.x1) + TILE_SIZE - 1, y1: tileCoordinate(bounds.y1) + TILE_SIZE - 1,
    };
    const cached = this.lastCoverage;
    const coverage = cached && sameBounds(cached.bounds, tileBounds) ? cached : {
      bounds: tileBounds, tiles: this.query(tileBounds),
    };
    this.lastCoverage = coverage;
    return (this.lastView = { bounds, coverage });
  }

  private invalidateCoverage(bounds: Bounds) {
    if (this.lastCoverage && intersects(this.lastCoverage.bounds, bounds)) {
      this.lastCoverage = undefined;
      this.lastView = undefined;
    }
  }

  private query(bounds: Bounds) {
    const tiles: Tile[] = [];
    for (let y = tileCoordinate(bounds.y0); y <= bounds.y1; y += TILE_SIZE) {
      for (let x = tileCoordinate(bounds.x0); x <= bounds.x1; x += TILE_SIZE) {
        const tile = this.tiles.get(cellKey(x, y));
        if (tile) tiles.push(tile);
      }
    }
    return tiles;
  }

  visibleLines(view: TileView) {
    return (view.lines ??= this.coveredLines(view.coverage).filter(({ bounds }) => intersects(bounds, view.bounds)));
  }

  visibleGlyphs(view: TileView, grid: Grid, source: string | undefined) {
    if (view.glyphs && view.glyphs.source === source) return view.glyphs.items;

    const { coverage, bounds: { x0, x1, y0, y1 } } = view;
    const cached = coverage.glyphs;
    const glyphs = cached && cached.source === source ? cached.items : this.coveredGlyphs(coverage, grid, source);
    const items = glyphs.filter(({ x, y }) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
    view.glyphs = { source, items };
    return items;
  }

  private coveredLines(coverage: TileCoverage) {
    if (coverage.lines) return coverage.lines;
    const lines = new Set<IndexedLine>();
    for (const tile of coverage.tiles) for (const entry of tile.lines) lines.add(entry);
    return (coverage.lines = [...lines].sort((a, b) => a.order - b.order));
  }

  private coveredGlyphs(coverage: TileCoverage, grid: Grid, source: string | undefined) {
    const items: StaticGlyph[] = [];
    const seen = new Set<string>();
    const { x0, x1, y0, y1 } = coverage.bounds;
    // Every line at a cell inside the view is itself visible there, so its owner can be resolved once per tile window.
    for (const { line, cells } of this.coveredLines(coverage)) {
      const faded = line.id === source;
      for (const cell of cells) {
        if (cell.x < x0 || cell.x > x1 || cell.y < y0 || cell.y > y1) continue;
        if (seen.has(cell.key)) continue;
        const shared = grid.get(cell.key)!.ids.length > 1;
        if (faded && shared) continue;
        seen.add(cell.key);
        items.push({ x: cell.x, y: cell.y, ch: cell.ch, shared, faded });
      }
    }
    coverage.glyphs = { source, items };
    return items;
  }

  hasDenseView(view: TileView) {
    if (view.dense !== undefined) return view.dense;
    const { bounds, coverage: { tiles } } = view;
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
      if (count > DENSE_CELL_COUNT) return (view.dense = true);
    }
    return (view.dense = false);
  }
}
