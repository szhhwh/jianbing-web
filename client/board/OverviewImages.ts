import { cellKey } from "../../shared/rules";
import { occupiedCells, TILE_SIZE, type Tile } from "./BoardTiles";

export const OVERVIEW_INK = "rgba(43,38,34,0.55)";
const PIXELS_PER_CELL = 16;
const SIZE = TILE_SIZE * PIXELS_PER_CELL;
// Each 256×256 bitmap accounts for 256 KiB of RGBA pixels.
const MAX_IMAGES = 64;

interface TileImages {
  occupied: ReadonlySet<number>;
  plain?: HTMLCanvasElement;
  masked?: { hidden: string; canvas: HTMLCanvasElement };
}

export class OverviewImages {
  private images = new Map<Tile, TileImages>();
  private imageCount = 0;

  clear() {
    this.images.clear();
    this.imageCount = 0;
  }

  get(tile: Tile, hiddenCells?: ReadonlySet<string>) {
    const occupied = occupiedCells(tile);
    let entry = this.images.get(tile);
    if (!entry || entry.occupied !== occupied) {
      this.remove(tile);
      entry = { occupied };
    }
    // Touch the entry for LRU eviction.
    this.images.delete(tile);
    this.images.set(tile, entry);

    const hidden = hiddenCells ? [...hiddenCells].sort().join(";") : "";
    const cached = hidden ? entry.masked?.canvas : entry.plain;
    if (cached && (!hidden || entry.masked?.hidden === hidden)) return cached;

    const canvas = cached ?? document.createElement("canvas");
    if (!cached) {
      canvas.width = canvas.height = SIZE;
      this.imageCount++;
    }
    const ctx = canvas.getContext("2d")!;
    if (cached) ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.beginPath();
    for (const offset of occupied) {
      const x = offset % TILE_SIZE;
      const y = Math.floor(offset / TILE_SIZE);
      if (hiddenCells?.has(cellKey(tile.x + x, tile.y + y))) continue;
      ctx.rect((x + 0.2) * PIXELS_PER_CELL, (y + 0.2) * PIXELS_PER_CELL, 0.6 * PIXELS_PER_CELL, 0.6 * PIXELS_PER_CELL);
    }
    ctx.fillStyle = OVERVIEW_INK;
    ctx.fill();
    if (hidden) entry.masked = { hidden, canvas };
    else entry.plain = canvas;
    while (this.imageCount > MAX_IMAGES) this.remove(this.images.keys().next().value!);
    return canvas;
  }

  private remove(tile: Tile) {
    const entry = this.images.get(tile);
    if (!entry) return;
    if (entry.plain) this.imageCount--;
    if (entry.masked) this.imageCount--;
    this.images.delete(tile);
  }
}
