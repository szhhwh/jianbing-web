import { BufferImageSource, ImageSource, Rectangle, RendererType, Texture, type Renderer } from "pixi.js";
import { BOARD_FONT } from "./appearance";
import { MAX_UPLOAD_BYTES, type PreparationBudget } from "./PreparationBudget";
import { FONT_SCALE } from "./style";

const SIZES = [12, 18, 27, 40, 60, 90, 135, 200];
const MAX_PIXELS = 8 * 1024 * 1024;
const PAGE_PIXELS = 64 * 1024;
const BASELINE = 0.03 / FONT_SCALE;
const slotSize = (size: number) => Math.ceil(size * 1.35);

interface Bucket {
  size: number;
  cell: number;
  columns: number;
  rows: number;
  glyphs: Map<string, Glyph>;
  tail?: GlyphPage;
}

export interface GlyphPage {
  bucket: Bucket;
  source: BufferImageSource | ImageSource;
  pixels?: Uint32Array;
  chars: string[];
  uploaded: number;
  usedAt: number;
}

export interface Glyph {
  texture: Texture;
  page: GlyphPage;
}

/** Bounded pages of white glyph coverage shared by Pixi's tinted sprites. */
export class GlyphAtlas {
  private buckets = new Map<number, Bucket>();
  private pages = new Set<GlyphPage>();
  private dirty = new Set<GlyphPage>();
  private pixels = 0;
  private frame = 1;
  private scratch?: CanvasRenderingContext2D;

  constructor(private readonly renderer: Renderer) {}

  static sizeFor(devicePixels: number) {
    return SIZES.find((size) => size >= devicePixels * 0.95) ?? SIZES[SIZES.length - 1];
  }

  /** Fit a first readable pass in the budget, leaving room for page allocation and other blocks. */
  static previewSizeFor(target: number, count: number) {
    const maxSlot = Math.sqrt(MAX_UPLOAD_BYTES / (2 * 4 * count));
    let preview = SIZES[0];
    for (const size of SIZES) {
      if (size > target || slotSize(size) > maxSlot) break;
      preview = size;
    }
    return preview;
  }

  /** A hidden chunk may outlive its pages. Only attach it after validating every page. */
  retain(pages: ReadonlySet<GlyphPage>) {
    for (const page of pages) if (!this.pages.has(page)) return false;
    for (const page of pages) page.usedAt = this.frame;
    return true;
  }

  cached(ch: string, size: number) {
    const glyph = this.buckets.get(size)?.glyphs.get(ch);
    if (glyph) glyph.page.usedAt = this.frame;
    return glyph;
  }

  /** Admit a miss before allocating or rasterizing it. Hits also pin the page for the current frame. */
  prepare(ch: string, size: number, budget: PreparationBudget): Glyph | undefined {
    const cached = this.cached(ch, size);
    if (cached) return cached;
    const bucket = this.bucket(size);
    const { cell, columns, rows } = bucket;
    let page = bucket.tail;
    if (page?.chars.length === columns * rows) {
      // Pay for a completed page before admitting work on the next one. The
      // scheduler sees raster and driver cost instead of only counting slots.
      if (this.dirty.has(page)) this.flushPage(page);
      page = undefined;
    }
    const slot = page?.chars.length ?? 0;
    const row = Math.floor(slot / columns);
    // First use allocates the bounded page. Later writes append only new glyphs,
    // grouped into the dirty row span. Charge each newly dirty row once.
    const bytes = !page ? cell * cell * columns * rows * 4 :
      page.uploaded > 0 && (page.uploaded === slot || slot % columns === 0) ? cell * cell * columns * 4 : 0;
    if (!budget.take(1, bytes)) return;
    page ??= this.addPage(bucket);
    const frame = new Rectangle(slot % columns * cell, row * cell, cell, cell);
    const glyph = { texture: new Texture({ source: page.source, frame }), page };
    page.chars.push(ch);
    page.usedAt = this.frame;
    this.dirty.add(page);
    bucket.glyphs.set(ch, glyph);
    return glyph;
  }

  /** Upload admitted work before any prepared chunk is rendered. */
  upload() {
    for (const page of this.dirty) this.flushPage(page);
  }

  private flushPage(page: GlyphPage) {
    const { uploaded, bucket, source } = page;
    this.rasterize(page);
    if (uploaded === 0) this.renderer.texture.initSource(source);
    else if (source instanceof BufferImageSource) {
      const firstRow = Math.floor(uploaded / bucket.columns) * bucket.cell;
      const endRow = Math.ceil(page.chars.length / bucket.columns) * bucket.cell;
      source.update(firstRow * source.width, endRow * source.width);
    } else source.update();
    page.uploaded = page.chars.length;
    this.dirty.delete(page);
  }

  endFrame() {
    const frame = this.frame++;
    if (this.pixels <= MAX_PIXELS) return;
    const idle = [...this.pages].filter((page) => page.usedAt < frame).sort((a, b) => a.usedAt - b.usedAt);
    for (const page of idle) {
      this.release(page);
      if (this.pixels <= MAX_PIXELS) break;
    }
  }

  clear() {
    for (const page of this.pages) this.release(page);
    this.buckets.clear();
  }

  private release(page: GlyphPage) {
    const { bucket, source } = page;
    for (const ch of page.chars) {
      bucket.glyphs.get(ch)!.texture.destroy(false);
      bucket.glyphs.delete(ch);
    }
    if (bucket.tail === page) bucket.tail = undefined;
    this.pixels -= source.width * source.height;
    source.destroy();
    // Detached sprites can hold the page record until the tile is seen again.
    page.pixels = undefined;
    page.chars.length = 0;
    this.pages.delete(page);
    this.dirty.delete(page);
  }

  private bucket(size: number) {
    let bucket = this.buckets.get(size);
    if (!bucket) {
      const cell = slotSize(size);
      const columns = Math.max(1, Math.floor(Math.sqrt(PAGE_PIXELS) / cell));
      const rows = Math.max(1, Math.floor(PAGE_PIXELS / (columns * cell * cell)));
      bucket = { size, cell, columns, rows, glyphs: new Map() };
      this.buckets.set(size, bucket);
    }
    return bucket;
  }

  private addPage(bucket: Bucket) {
    const width = bucket.cell * bucket.columns;
    const height = bucket.cell * bucket.rows;
    const pixelCount = width * height;
    let page: GlyphPage;
    // A one-slot page is immutable once initialized, so it can go straight
    // from font rasterization to Pixi without reading and repacking its pixels.
    if (bucket.columns * bucket.rows === 1 || this.renderer.type === RendererType.CANVAS) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      page = { bucket, source: new ImageSource({ resource: canvas, scaleMode: "linear" }), chars: [], uploaded: 0, usedAt: this.frame };
    } else {
      const pixels = new Uint32Array(pixelCount);
      const source = new BufferImageSource({
        width, height, resource: new Uint8Array(pixels.buffer), format: "rgba8unorm",
        alphaMode: "premultiplied-alpha", scaleMode: "linear",
      });
      page = { bucket, source, pixels, chars: [], uploaded: 0, usedAt: this.frame };
    }
    bucket.tail = page;
    this.pages.add(page);
    this.pixels += pixelCount;
    return page;
  }

  private rasterize(page: GlyphPage) {
    const { source, bucket: { size, cell, columns }, uploaded, chars, pixels } = page;
    const canvasPage = source instanceof ImageSource ? source.resource as HTMLCanvasElement : undefined;
    const ctx = canvasPage?.getContext("2d") ?? (this.scratch ??=
      document.createElement("canvas").getContext("2d", { willReadFrequently: true })!);
    const firstRow = Math.floor(uploaded / columns);
    const lastRow = Math.floor((chars.length - 1) / columns);
    const singleRow = firstRow === lastRow;
    const x0 = pixels && singleRow ? uploaded % columns * cell : 0;
    const y0 = pixels ? firstRow * cell : 0;
    const width = singleRow ? (chars.length - uploaded) * cell : source.width;
    const height = (lastRow - firstRow + 1) * cell;
    if (pixels) {
      if (ctx.canvas.width < width) ctx.canvas.width = width;
      if (ctx.canvas.height < height) ctx.canvas.height = height;
      ctx.clearRect(0, 0, width, height);
    }
    ctx.font = `${size}px ${BOARD_FONT}`;
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const baseline = cell / 2 + size * BASELINE;
    for (let i = uploaded; i < chars.length; i++) {
      const x = i % columns * cell - x0;
      const y = Math.floor(i / columns) * cell - y0;
      ctx.fillText(chars[i], x + cell / 2, y + baseline);
    }
    if (!pixels) return;
    const { data } = ctx.getImageData(0, 0, width, height);
    for (let i = uploaded; i < chars.length; i++) {
      const x = i % columns * cell;
      const y = Math.floor(i / columns) * cell;
      for (let row = 0; row < cell; row++) {
        const output = (y + row) * source.width + x;
        let alpha = ((y - y0 + row) * width + x - x0) * 4 + 3;
        // A white glyph premultiplied by coverage has the same value in all four channels.
        for (let j = 0; j < cell; j++, alpha += 4) pixels[output + j] = data[alpha] * 0x01010101;
      }
    }
  }
}
