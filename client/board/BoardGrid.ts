import type { Graphics } from "pixi.js";
import type { BoardSize } from "../../shared/rules";
import type { Bounds } from "./BoardTiles";
import type { BoardView, Rect } from "./shapes";
import { CELL, COLORS } from "./style";

function drawLines(graphics: Graphics, view: BoardView, bounds: Bounds, rect: Rect, stride: number, color: string) {
  for (let column = Math.ceil(bounds.x0 / stride) * stride; column <= bounds.x1; column += stride) {
    const screenX = Math.round(view.toScreen(column * CELL, 0).x) + 0.5;
    graphics.moveTo(screenX, rect.top).lineTo(screenX, rect.bottom);
  }
  for (let row = Math.ceil(bounds.y0 / stride) * stride; row <= bounds.y1; row += stride) {
    const screenY = Math.round(view.toScreen(0, row * CELL).y) + 0.5;
    graphics.moveTo(rect.left, screenY).lineTo(rect.right, screenY);
  }
  graphics.stroke({ color, width: 1 });
}

export function drawBoardGrid(graphics: Graphics, view: BoardView, bounds: Bounds, size?: BoardSize) {
  graphics.clear();
  const spacing = CELL * view.cam.z;
  const origin = view.toScreen(0, 0);
  if (!size) {
    if (spacing >= 18) {
      drawLines(graphics, view, bounds, { left: 0, top: 0, right: view.w, bottom: view.h }, 1, COLORS.grid);
    }
    graphics.circle(origin.x, origin.y, Math.max(2, 3 * view.cam.z)).fill(COLORS.origin);
    return;
  }

  const { x: left, y: top } = origin;
  const width = size.width * spacing;
  const height = size.height * spacing;
  const right = left + width;
  const bottom = top + height;
  graphics.rect(0, 0, view.w, view.h).fill(COLORS.outside);
  graphics.rect(left, top, width, height).fill(COLORS.paper);
  const stride = [1, 5, 10, 50, 100].find((step) => step * spacing >= 10);
  if (stride) {
    const interior = {
      x0: Math.max(1, bounds.x0), y0: Math.max(1, bounds.y0),
      x1: Math.min(size.width - 1, bounds.x1), y1: Math.min(size.height - 1, bounds.y1),
    };
    drawLines(graphics, view, interior, { left, top, right, bottom }, stride, COLORS.fixedGrid);
  }
  graphics.rect(left, top, width, height).stroke({ color: COLORS.border, width: 1.5 });
  const corner = Math.min(14, width / 4, height / 4);
  if (corner < 3) return;
  for (const edgeX of [left, right]) {
    for (const edgeY of [top, bottom]) {
      graphics.moveTo(edgeX + (edgeX === left ? corner : -corner), edgeY)
        .lineTo(edgeX, edgeY).lineTo(edgeX, edgeY + (edgeY === top ? corner : -corner));
    }
  }
  graphics.stroke({ color: COLORS.corner, width: 3 });
}
