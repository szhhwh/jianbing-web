import { expect, it } from "vitest";
import { BoardTiles } from "../client/board/BoardTiles";
import type { Line } from "../shared/protocol";
import { addToGrid, buildGrid, removeFromGrid } from "../shared/rules";

it("裁掉视口外的反向字格，并保留拿起诗句后的共享格绘制顺序", () => {
  const metadata = { authorId: "u", version: 1, createdAt: 0, updatedAt: 0, deleted: false };
  const reverse: Line = { ...metadata, id: "reverse", text: "𠮷明月光", o: "hr", x: 1, y: 0 };
  const vertical: Line = { ...metadata, id: "vertical", text: "山明川", o: "v", x: 0, y: -1 };
  const lines = new Map([reverse, vertical].map((line) => [line.id, line]));
  const tiles = new BoardTiles();
  const grid = buildGrid(lines.values());
  tiles.sync(lines);

  const viewport = tiles.view({ x0: 0, y0: -1, x1: 1, y1: 1 });
  expect(tiles.visibleGlyphs(viewport, grid, undefined)).toEqual([
    { x: 1, y: 0, ch: "𠮷", shared: false, faded: false },
    { x: 0, y: 0, ch: "明", shared: true, faded: false },
    { x: 0, y: -1, ch: "山", shared: false, faded: false },
    { x: 0, y: 1, ch: "川", shared: false, faded: false },
  ]);
  expect(tiles.visibleGlyphs(viewport, grid, reverse.id)).toEqual([
    { x: 1, y: 0, ch: "𠮷", shared: false, faded: true },
    { x: 0, y: -1, ch: "山", shared: false, faded: false },
    { x: 0, y: 0, ch: "明", shared: true, faded: false },
    { x: 0, y: 1, ch: "川", shared: false, faded: false },
  ]);

  const panned = tiles.view({ x0: -2, y0: -1, x1: -1, y1: 1 });
  expect(tiles.visibleGlyphs(panned, grid, undefined).map(({ ch }) => ch)).toEqual(["月", "光"]);
});

it("视口在同一批分块内移动时复用字格布局，关联诗句变更后重新计算交叉格", () => {
  const metadata = { authorId: "u", version: 1, createdAt: 0, updatedAt: 0, deleted: false };
  const horizontal: Line = { ...metadata, id: "h", text: "山月光", o: "h", x: 3, y: 4 };
  const vertical: Line = { ...metadata, id: "v", text: "月高", o: "v", x: 4, y: 4 };
  const far: Line = { ...metadata, id: "far", text: "夜雨", o: "h", x: 32, y: 32 };
  const lines = new Map([horizontal, vertical, far].map((line) => [line.id, line]));
  const grid = buildGrid(lines.values());
  const tiles = new BoardTiles();
  tiles.sync(lines);

  const first = tiles.view({ x0: 3, y0: 4, x1: 4, y1: 5 });
  tiles.visibleGlyphs(first, grid, undefined);
  const panned = tiles.view({ x0: 4, y0: 4, x1: 5, y1: 5 });
  expect(panned.coverage).toBe(first.coverage);
  expect(tiles.visibleGlyphs(panned, grid, undefined)).toEqual([
    { x: 4, y: 4, ch: "月", shared: true, faded: false },
    { x: 5, y: 4, ch: "光", shared: false, faded: false },
    { x: 4, y: 5, ch: "高", shared: false, faded: false },
  ]);

  const farMoved = { ...far, x: 40, version: 2 };
  removeFromGrid(grid, far);
  addToGrid(grid, farMoved);
  tiles.update(farMoved);
  expect(tiles.view(panned.bounds)).toBe(panned);

  const verticalMoved = { ...vertical, x: 6, version: 2 };
  removeFromGrid(grid, vertical);
  addToGrid(grid, verticalMoved);
  tiles.update(verticalMoved);
  const updated = tiles.view(panned.bounds);
  expect(updated.coverage).not.toBe(panned.coverage);
  expect(tiles.visibleGlyphs(updated, grid, undefined)).toEqual([
    { x: 4, y: 4, ch: "月", shared: false, faded: false },
    { x: 5, y: 4, ch: "光", shared: false, faded: false },
  ]);
});
