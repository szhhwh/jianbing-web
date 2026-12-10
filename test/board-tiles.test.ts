import { expect, it } from "vitest";
import { BoardTiles } from "../client/board/BoardTiles";
import type { Line } from "../shared/protocol";
import { addToGrid, buildGrid, removeFromGrid } from "../shared/rules";

const metadata = { authorId: "u", version: 1, createdAt: 0, updatedAt: 0, deleted: false };

it("诗句底色归入左上角所在分块，字格按所在分块列出并标记共享格", () => {
  const reverse: Line = { ...metadata, id: "reverse", text: "𠮷明月光", o: "hr", x: 1, y: 0 };
  const vertical: Line = { ...metadata, id: "vertical", text: "山明川", o: "v", x: 0, y: -1 };
  const lines = new Map([reverse, vertical].map((line) => [line.id, line]));
  const tiles = new BoardTiles();
  const grid = buildGrid(lines.values());
  tiles.sync(lines);

  const bounds = { x0: 0, y0: -1, x1: 1, y1: 1 };
  const near = tiles.tilesNear(bounds);
  expect(near.map(({ x, y }) => [x, y])).toEqual([[0, -16], [-16, 0], [0, 0]]);
  expect(tiles.tilesNear(bounds, false).map(({ x, y }) => [x, y])).toEqual([[0, -16], [0, 0]]);
  const [upperRight, lowerLeft, lowerRight] = near;

  // The reversed line spans x = -2..1 from its first character at x = 1.
  expect(tiles.anchored(lowerLeft).lines.map(({ line }) => line.id)).toEqual(["reverse"]);
  expect(tiles.anchored(lowerLeft).extent).toEqual({ x0: -16, y0: 0, x1: 1, y1: 15 });
  expect(tiles.anchored(upperRight).lines.map(({ line }) => line.id)).toEqual(["vertical"]);
  expect(tiles.anchored(lowerRight).lines).toEqual([]);

  expect(tiles.cells(lowerRight, grid).map(({ x, y, ch, ids }) => ({ x, y, ch, ids }))).toEqual([
    { x: 1, y: 0, ch: "𠮷", ids: ["reverse"] },
    { x: 0, y: 0, ch: "明", ids: ["reverse", "vertical"] },
    { x: 0, y: 1, ch: "川", ids: ["vertical"] },
  ]);
  expect(tiles.cells(lowerLeft, grid).map(({ ch }) => ch)).toEqual(["月", "光"]);
  expect(tiles.touches(lowerLeft, "reverse")).toBe(true);
  expect(tiles.touches(lowerLeft, "vertical")).toBe(false);
});

it("诗句变化只让经过的分块失效，并在重新计算时反映新的交叉", () => {
  const horizontal: Line = { ...metadata, id: "h", text: "山月光", o: "h", x: 3, y: 4 };
  const vertical: Line = { ...metadata, id: "v", text: "月高", o: "v", x: 4, y: 4 };
  const far: Line = { ...metadata, id: "far", text: "夜雨", o: "h", x: 32, y: 32 };
  const lines = new Map([horizontal, vertical, far].map((line) => [line.id, line]));
  const grid = buildGrid(lines.values());
  const tiles = new BoardTiles();
  tiles.sync(lines);

  const [tile] = tiles.tilesNear({ x0: 3, y0: 4, x1: 5, y1: 5 });
  const version = tile.version;
  const cells = tiles.cells(tile, grid);
  expect(tiles.cells(tile, grid)).toBe(cells);
  expect(cells.find(({ ch }) => ch === "月")?.ids).toEqual(["h", "v"]);

  const farMoved = { ...far, x: 40, version: 2 };
  removeFromGrid(grid, far);
  addToGrid(grid, farMoved);
  tiles.update(farMoved);
  expect(tile.version).toBe(version);
  expect(tiles.cells(tile, grid)).toBe(cells);

  const verticalMoved = { ...vertical, x: 6, version: 2 };
  removeFromGrid(grid, vertical);
  addToGrid(grid, verticalMoved);
  tiles.update(verticalMoved);
  expect(tile.version).not.toBe(version);
  expect(tiles.cells(tile, grid).map(({ x, y, ch, ids }) => ({ x, y, ch, ids }))).toEqual([
    { x: 3, y: 4, ch: "山", ids: ["h"] },
    { x: 4, y: 4, ch: "月", ids: ["h"] },
    { x: 5, y: 4, ch: "光", ids: ["h"] },
    { x: 6, y: 4, ch: "月", ids: ["v"] },
    { x: 6, y: 5, ch: "高", ids: ["v"] },
  ]);
});
