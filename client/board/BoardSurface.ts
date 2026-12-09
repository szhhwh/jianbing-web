interface Surface {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

/** Keep the two pixel densities available without presenting two canvases at once. */
export class BoardSurface {
  private detail: Surface;
  private overview: Surface | undefined;
  private active: Surface;

  constructor(private viewport: HTMLElement, private invalidate: () => void) {
    this.active = this.detail = this.create();
    viewport.append(this.detail.canvas);
  }

  private create(): Surface {
    const canvas = document.createElement("canvas");
    canvas.className = "board-canvas";
    canvas.addEventListener("contextrestored", this.invalidate);
    return { canvas, ctx: canvas.getContext("2d")! };
  }

  get ctx() {
    return this.active.ctx;
  }

  resize(width: number, height: number, useOverview: boolean, coversSurface: boolean) {
    const previous = this.active;
    if (previous.canvas.width === width && previous.canvas.height === height) return false;

    if (useOverview && !this.overview) {
      this.overview = this.create();
      this.overview.canvas.hidden = true;
      this.viewport.append(this.overview.canvas);
    }
    const next = useOverview ? this.overview! : this.detail;
    const { canvas, ctx } = next;
    const resized = canvas.width !== width || canvas.height !== height;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (next !== previous) {
      // The original single canvas starts with transparent pixels after a size change.
      if (!resized && !coversSurface) {
        ctx.resetTransform();
        ctx.clearRect(0, 0, width, height);
      }
      previous.canvas.hidden = true;
      canvas.hidden = false;
      this.active = next;
    }
    return true;
  }

  destroy() {
    this.detail.canvas.remove();
    this.overview?.canvas.remove();
  }
}
