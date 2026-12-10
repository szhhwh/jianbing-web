import { ImageSource, Rectangle, Texture, TextureStyle } from "pixi.js";
import { BOARD_FONT } from "./appearance";
import { FONT_SCALE } from "./style";

/** Rasterized font sizes in device pixels. Sprites scale the nearest larger size to the current zoom. */
const SIZES = [12, 18, 27, 40, 60, 90, 135, 200];
// Pixels of glyph pages kept across sizes, about 32 MiB of RGBA.
const MAX_PIXELS = 8 * 1024 * 1024;
// The board draws each glyph 3% of a cell below the middle baseline.
const BASELINE = 0.03 / FONT_SCALE;

interface Page {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  source: ImageSource;
  dirty: boolean;
}

interface Bucket {
  id: number;
  size: number;
  cell: number;
  perRow: number;
  pages: Page[];
  glyphs: Map<string, Texture>;
  usedAt: number;
}

/** White glyph pages shared by every board sprite. Sprites color them with a tint. */
export class GlyphAtlas {
  private buckets = new Map<number, Bucket>();
  private pixels = 0;
  private frame = 0;
  private nextId = 1;
  private style = new TextureStyle({ scaleMode: "linear" });

  /** The rasterized size for glyphs shown at the given font size in device pixels. */
  static sizeFor(devicePixels: number) {
    return SIZES.find((size) => size >= devicePixels * 0.95) ?? SIZES[SIZES.length - 1];
  }

  /** Changes when the glyphs of a size were released, so cached sprites must be rebuilt. */
  id(size: number) {
    return this.bucket(size).id;
  }

  /** Keep the textures still referenced by a visible chunk alive through this frame. */
  retain(size: number, id: number): boolean {
    const bucket = this.buckets.get(size);
    if (!bucket || bucket.id !== id) return false;
    bucket.usedAt = this.frame;
    return true;
  }

  glyph(ch: string, size: number): Texture {
    const bucket = this.bucket(size);
    const cached = bucket.glyphs.get(ch);
    if (cached) return cached;

    const index = bucket.glyphs.size;
    const perPage = bucket.perRow * bucket.perRow;
    const page = bucket.pages[Math.floor(index / perPage)] ?? this.addPage(bucket);
    const slot = index % perPage;
    const x = (slot % bucket.perRow) * bucket.cell;
    const y = Math.floor(slot / bucket.perRow) * bucket.cell;
    page.ctx.fillText(ch, x + bucket.cell / 2, y + bucket.cell / 2 + size * BASELINE);
    page.dirty = true;
    const texture = new Texture({ source: page.source, frame: new Rectangle(x, y, bucket.cell, bucket.cell) });
    bucket.glyphs.set(ch, texture);
    return texture;
  }

  /** Upload glyphs added since the last frame. Call before rendering. */
  upload() {
    for (const bucket of this.buckets.values()) {
      for (const page of bucket.pages) {
        if (!page.dirty) continue;
        page.dirty = false;
        page.source.update();
      }
    }
  }

  /** Release sizes which this frame did not use once the pages exceed the budget. Call after rendering. */
  endFrame() {
    const frame = this.frame++;
    if (this.pixels <= MAX_PIXELS) return;
    const idle = [...this.buckets.values()].filter((bucket) => bucket.usedAt < frame).sort((a, b) => a.usedAt - b.usedAt);
    for (const bucket of idle) {
      if (this.pixels <= MAX_PIXELS) break;
      this.release(bucket);
    }
  }

  clear() {
    for (const bucket of [...this.buckets.values()]) this.release(bucket);
  }

  private release(bucket: Bucket) {
    for (const texture of bucket.glyphs.values()) texture.destroy(false);
    for (const page of bucket.pages) {
      page.source.destroy();
      this.pixels -= page.canvas.width * page.canvas.height;
      page.canvas.width = page.canvas.height = 0;
    }
    this.buckets.delete(bucket.size);
  }

  private bucket(size: number) {
    let bucket = this.buckets.get(size);
    if (!bucket) {
      // Leave room for ink outside the em box.
      const cell = Math.ceil(size * 1.35);
      const perRow = Math.max(4, Math.min(16, Math.floor(1024 / cell)));
      bucket = { id: this.nextId++, size, cell, perRow, pages: [], glyphs: new Map(), usedAt: 0 };
      this.buckets.set(size, bucket);
    }
    bucket.usedAt = this.frame;
    return bucket;
  }

  private addPage(bucket: Bucket): Page {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = bucket.cell * bucket.perRow;
    const ctx = canvas.getContext("2d")!;
    ctx.font = `${bucket.size}px ${BOARD_FONT}`;
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const source = new ImageSource({
      resource: canvas,
      alphaMode: "premultiply-alpha-on-upload",
      // Sizes step by 1.5×, so a sprite never minifies a page enough to need mip levels.
      autoGenerateMipmaps: false,
    });
    source.style = this.style;
    const page = { canvas, ctx, source, dirty: true };
    bucket.pages.push(page);
    this.pixels += canvas.width * canvas.height;
    return page;
  }
}
