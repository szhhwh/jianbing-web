import { Texture, type Graphics } from "pixi.js";
import type { Orientation } from "../../shared/rules";
import type { Line } from "../../shared/protocol";

export type Point = { x: number; y: number };
export type Geom = Pick<Line, "text" | "o" | "x" | "y"> & { o: Orientation };
export type Rect = { left: number; top: number; right: number; bottom: number };

export interface BoardView {
  readonly cam: Point & { z: number };
  readonly zoomFocus: Point | null;
  readonly w: number;
  readonly h: number;
  toScreen(wx: number, wy: number): Point;
  toWorld(sx: number, sy: number): Point;
  rectOf(geometry: Geom): Rect;
}

/** Rounded rectangle which, like the original Canvas path, disappears at a negative size. */
export function roundRect(g: Graphics, x: number, y: number, w: number, h: number, r: number) {
  if (w < 0 || h < 0) return false;
  g.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)));
  return true;
}

function roundRectPoints(x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const points: number[] = [];
  const corner = (cx: number, cy: number, from: number) => {
    const steps = r > 0 ? Math.max(2, Math.ceil(r / 3)) : 0;
    for (let i = 0; i <= steps; i++) {
      const a = from + (i / Math.max(1, steps)) * (Math.PI / 2);
      points.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
  };
  // Start where Canvas starts the path: the top edge after the top-left corner.
  points.push(x + r, y);
  corner(x + w - r, y + r, -Math.PI / 2);
  corner(x + w - r, y + h - r, 0);
  corner(x + r, y + h - r, Math.PI / 2);
  corner(x + r, y + r, Math.PI);
  points.push(x + r, y);
  return points;
}

/** Dashed outline of a rounded rectangle; Graphics strokes have no dash pattern. */
export function dashedRoundRect(g: Graphics, x: number, y: number, w: number, h: number, r: number, on: number, off: number) {
  if (w < 0 || h < 0) return false;
  const points = roundRectPoints(x, y, w, h, r);
  let drawing = true;
  let left = on;
  let px = points[0];
  let py = points[1];
  g.moveTo(px, py);
  for (let i = 2; i < points.length; i += 2) {
    const nx = points[i];
    const ny = points[i + 1];
    let length = Math.hypot(nx - px, ny - py);
    while (length > 0) {
      const stepLength = Math.min(left, length);
      const t = stepLength / length;
      px += (nx - px) * t;
      py += (ny - py) * t;
      if (drawing) g.lineTo(px, py);
      else g.moveTo(px, py);
      length -= stepLength;
      left -= stepLength;
      if (left <= 1e-6) {
        drawing = !drawing;
        left = drawing ? on : off;
      }
    }
  }
  return true;
}

/** Diagonal hatching clipped to a square, matching the conflict pattern. */
export function hatch(g: Graphics, x: number, y: number, size: number) {
  for (let d = -size; d < size; d += 7) {
    // The stroke runs from (x + d, y + size) to (x + d + size, y); keep the part inside the square.
    const u0 = Math.max(0, -d);
    const u1 = Math.min(size, size - d);
    if (u1 <= u0) continue;
    g.moveTo(x + d + u0, y + size - u0).lineTo(x + d + u1, y + size - u1);
  }
}

/** Arc of a circle as its own subpath. */
export function arc(g: Graphics, x: number, y: number, r: number, from: number, to: number) {
  g.moveTo(x + Math.cos(from) * r, y + Math.sin(from) * r).arc(x, y, r, from, to);
}

let bleed: Texture | undefined;

/** White radial falloff from full to no opacity; tinted with ink for the glyph bleed. */
export function bleedTexture() {
  if (bleed) return bleed;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return (bleed = Texture.from(canvas));
}
