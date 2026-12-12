import { expect, it } from "vitest";
import { CELL, fixedBoardZoom, newLinePosition } from "../client/board/layout";
import { checkPlacement, ORIENTATIONS } from "../shared/rules";

it("全览能在手机上完整显示最大诗盘和窄长诗盘", () => {
  for (const size of [{ width: 500, height: 500 }, { width: 1, height: 500 }, { width: 500, height: 1 }]) {
    const zoom = fixedBoardZoom(size, 320, 520);
    expect(zoom).toBeGreaterThan(0);
    expect(Math.round(zoom * CELL * size.width)).toBeLessThanOrEqual(280);
    expect(Math.round(zoom * CELL * size.height)).toBeLessThanOrEqual(480);
  }
});

it("新句能贴边放满偶数个格子，靠近边缘时仍保持方向", () => {
  const size = { width: 4, height: 4 };
  for (const center of [{ x: 0, y: 3 }, { x: 2, y: 2 }, { x: 3, y: 0 }]) {
    for (const orientation of ORIENTATIONS) {
      const anchor = newLinePosition(center, 4, orientation, size);
      const geom = { ...anchor, text: "春江花月", o: orientation };
      expect(checkPlacement(geom, new Map(), undefined, size).ok).toBe(true);
    }
  }
});
