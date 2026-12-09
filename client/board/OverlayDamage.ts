export interface PaintBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const MAX_REGIONS = 8;

function combine(a: PaintBounds, b: PaintBounds): PaintBounds {
  return {
    left: Math.min(a.left, b.left), top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom),
  };
}

function area(bounds: PaintBounds) {
  return (bounds.right - bounds.left) * (bounds.bottom - bounds.top);
}

export class OverlayDamage {
  private left = Infinity;
  private top = Infinity;
  private right = -Infinity;
  private bottom = -Infinity;
  private entireSurface = false;
  private regions: PaintBounds[] = [];
  private combined = false;

  clear() {
    this.resetRegion();
    this.entireSurface = false;
    this.regions.length = 0;
    this.combined = false;
  }

  private resetRegion() {
    this.left = this.top = Infinity;
    this.right = this.bottom = -Infinity;
  }

  private currentBounds(): PaintBounds {
    const { left, top, right, bottom } = this;
    return { left, top, right, bottom };
  }

  nextRegion() {
    if (this.entireSurface || this.combined || this.left === Infinity) return;
    if (this.regions.length < MAX_REGIONS - 1) {
      this.regions.push(this.currentBounds());
      this.resetRegion();
      return;
    }
    // Keep restoration bounded even if many members or labels are animated together.
    const bounds = this.regions.reduce(combine, this.currentBounds());
    this.left = bounds.left;
    this.top = bounds.top;
    this.right = bounds.right;
    this.bottom = bounds.bottom;
    this.regions.length = 0;
    this.combined = true;
  }

  include(x: number, y: number, width: number, height: number) {
    this.left = Math.min(this.left, x);
    this.top = Math.min(this.top, y);
    this.right = Math.max(this.right, x + width);
    this.bottom = Math.max(this.bottom, y + height);
  }

  circle(x: number, y: number, radius: number) {
    this.include(x - radius, y - radius, radius * 2, radius * 2);
  }

  text(x: number, y: number, metrics: TextMetrics) {
    const { actualBoundingBoxLeft: left, actualBoundingBoxRight: right,
      actualBoundingBoxAscent: top, actualBoundingBoxDescent: bottom } = metrics;
    if ([left, right, top, bottom].every(Number.isFinite)) {
      this.include(x - left, y - top, left + right, top + bottom);
    } else {
      this.includeSurface();
    }
  }

  includeSurface() {
    this.entireSurface = true;
  }

  deviceBounds(width: number, height: number, dpr: number): PaintBounds | null {
    if (this.entireSurface) return { left: 0, top: 0, right: width, bottom: height };
    return this.toDevice(this.regions.reduce(combine, this.currentBounds()), width, height, dpr);
  }

  private toDevice(bounds: PaintBounds, width: number, height: number, dpr: number): PaintBounds | null {
    // Include whole device pixels around antialiased edges.
    const left = Math.max(0, Math.floor(bounds.left * dpr) - 2);
    const top = Math.max(0, Math.floor(bounds.top * dpr) - 2);
    const right = Math.min(width, Math.ceil(bounds.right * dpr) + 2);
    const bottom = Math.min(height, Math.ceil(bounds.bottom * dpr) + 2);
    return right > left && bottom > top ? { left, top, right, bottom } : null;
  }

  restore(ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, dpr: number) {
    if (this.entireSurface) {
      ctx.drawImage(image, 0, 0);
      return;
    }
    if (!this.regions.length) {
      const bounds = this.toDevice(this.currentBounds(), image.width, image.height, dpr);
      if (bounds) this.copy(ctx, image, bounds);
      return;
    }
    const regions: PaintBounds[] = [];
    for (const region of [...this.regions, this.currentBounds()]) {
      let bounds = this.toDevice(region, image.width, image.height, dpr);
      if (!bounds) continue;
      // Merge when the larger copy saves a call without increasing the total pixel area.
      for (let i = 0; i < regions.length;) {
        const joined = combine(bounds, regions[i]);
        if (area(joined) <= area(bounds) + area(regions[i])) {
          bounds = joined;
          regions.splice(i, 1);
          i = 0;
        } else {
          i++;
        }
      }
      regions.push(bounds);
    }
    for (const bounds of regions) this.copy(ctx, image, bounds);
  }

  private copy(ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, { left, top, right, bottom }: PaintBounds) {
    ctx.drawImage(image, left, top, right - left, bottom - top, left, top, right - left, bottom - top);
  }
}
