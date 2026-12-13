import { describe, expect, it } from "vitest";
import { BoardLines } from "../shared/line-ops";
import type { Line } from "../shared/protocol";
import { boardStats, searchLines } from "../client/room/board-stats";

function placed(id: string, text: string, createdAt: number, fields: Partial<Line> = {}): Line {
  return { id, text, createdAt, updatedAt: createdAt, authorId: "one", x: 0, y: 0, o: "h",
    deleted: false, version: 1, ...fields };
}

const original = placed("first", "春江月", 1, { updatedAt: 10 });
const repeat = placed("repeat", "春江月", 4, { x: 6, y: 4, o: "vr", authorId: "two" });
const crossing = placed("cross", "明月𠀀", 2, { x: 2, y: -1, o: "v" });
const overlap = placed("overlap", "长水月江", 3, { x: 4, o: "hr" });
const sample = () => new BoardLines([repeat, original, crossing, overlap]);

describe("诗盘统计", () => {
  it("同一诗句共用多格只算一次相交，三句同格只计一个共用格", () => {
    const stats = boardStats(sample());
    expect(stats).toMatchObject({ characters: 13, occupied: 10, shared: 2, count: 4 });
    expect(stats.groups.size).toBe(3);
    expect(stats.best?.links).toBe(2);
    expect(stats.groups.get("春江月")?.find(item => item.line.id === "first")?.links).toBe(2);
    expect(stats.frequent.slice(0, 2)).toEqual([["月", 4], ["江", 3]]);
    expect(stats.lengths).toEqual([[3, 3], [4, 1]]);
    expect(stats.authors).toEqual([["one", 3], ["two", 1]]);
  });

  it("移动、删除后使用当前盘面，空盘和无相交时不推荐诗句", () => {
    const board = new BoardLines([original, crossing]);
    board.apply({ ...crossing, x: 10 });
    expect(boardStats(board).best).toBeUndefined();
    board.apply({ ...original, deleted: true });
    board.apply({ ...crossing, deleted: true });
    expect(boardStats(board)).toMatchObject({ count: 0, shared: 0, occupied: 0, frequent: [] });
  });

  it("按正文归组，支持单字、标点、作者与长度筛选", () => {
    const stats = boardStats(sample());
    expect(searchLines(stats, " 𠀀。", "all", "latest").count).toBe(1);
    expect(searchLines(stats, "春，江", "repeated", "latest").groups[0]).toHaveLength(2);
    expect(searchLines(stats, "月", { author: "one" }, "latest").count).toBe(3);
    expect(searchLines(stats, "", { length: 3 }, "latest")).toMatchObject({ count: 3 });
    expect(searchLines(stats, "雪", "all", "latest").groups).toEqual([]);
  });

  it("每组首句和组间均按所选顺序排列，不改变原分组", () => {
    const stats = boardStats(sample());
    const first = searchLines(stats, "", "all", "first");
    expect(first.groups[0][0].line.id).toBe("first");
    expect(searchLines(stats, "", "all", "latest").groups[0][0].line.id).toBe("repeat");
    expect(searchLines(stats, "", "all", "longest").groups[0][0].line.id).toBe("overlap");
    expect(searchLines(stats, "", "repeated", "links").groups[0][0].line.id).toBe("first");
    expect(first.groups[0][0].line.id).toBe("first");
  });
});
