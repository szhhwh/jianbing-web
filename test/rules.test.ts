import { describe, expect, it } from "vitest";
import { BoardLines } from "../shared/line-ops";
import type { Line } from "../shared/protocol";
import {
  addToGrid,
  buildGrid,
  checkPlacement,
  normalizeText,
  removeFromGrid,
  lineBounds,
  MAX_COORDINATE,
  reorient,
  rotateAround,
  type LineGeom,
  type Orientation,
} from "../shared/rules";

const L = (id: string, text: string, o: Orientation, x: number, y: number): LineGeom => ({ id, text, o, x, y });

describe("诗盘正文计数", () => {
  it("快照与增量操作保持一致，改字排除自身，移动保留历史重复", () => {
    const first: Line = {
      ...L("first", "床前明月光", "h", 0, 0), authorId: "owner",
      createdAt: 1, updatedAt: 1, version: 1, deleted: false,
    };
    const second = { ...first, id: "second", authorId: "member", y: 1 };
    const board = new BoardLines([first, second]);
    expect(board.count(first.text)).toBe(2);
    expect(board.count(first.text, first.id)).toBe(1);
    const moved = { ...second, y: 2 };
    expect(board.check(moved, second.id, undefined, true).ok).toBe(true);
    expect(board.check(moved, undefined, undefined, true).reason).toBe("DUPLICATE_TEXT");
    expect(board.check(moved, undefined, undefined, false).ok).toBe(true);
    board.apply(moved);
    expect(board.count(first.text)).toBe(2);
    const edited = { ...moved, text: "疑是地上霜" };
    board.apply(edited);
    expect(board.count(first.text)).toBe(1);
    expect(board.count(edited.text, first.id)).toBe(1);
    board.apply({ ...edited, deleted: true });
    expect(board.count(edited.text)).toBe(0);
    board.apply(edited);
    expect(board.count(edited.text)).toBe(1);
    expect(board.check(edited, undefined, undefined, false).reason).toBe("DUPLICATE");
  });
});

describe("normalizeText", () => {
  it("去掉标点与空白", () => {
    expect(normalizeText(" 床前明月光，")).toEqual({ ok: true, text: "床前明月光", chars: Array.from("床前明月光") });
  });
  it("拒绝非汉字", () => {
    expect(normalizeText("hello").ok).toBe(false);
    expect(normalizeText("明月😀").ok).toBe(false);
    expect(normalizeText("明月1").ok).toBe(false);
  });
  it("长度限制", () => {
    expect(normalizeText("月").ok).toBe(false);
    expect(normalizeText("月".repeat(20)).ok).toBe(true);
    expect(normalizeText("月".repeat(21)).ok).toBe(false);
  });
  it("扩展区汉字按一个字计", () => {
    const r = normalizeText("𠮷野家");
    expect(r.ok && r.chars.length).toBe(3);
  });
  it("〇 视为汉字", () => {
    expect(normalizeText("二〇").ok).toBe(true);
  });
});

describe("checkPlacement", () => {
  const base = L("a", "白日依山尽", "h", 0, 0);
  const grid = () => buildGrid([base]);

  it("空白处可以放", () => {
    const r = checkPlacement(L("x", "黄河入海流", "h", 0, 5), grid());
    expect(r.ok).toBe(true);
    expect(r.newCells).toBe(5);
  });

  it("十字交叉同字共享", () => {
    // 竖排“青山”中的“山”落在 (3,0)
    const r = checkPlacement(L("x", "青山", "v", 3, -1), grid());
    expect(r.ok).toBe(true);
    expect(r.shares).toEqual([{ x: 3, y: 0 }]);
  });

  it("交叉异字冲突", () => {
    const r = checkPlacement(L("x", "青水", "v", 3, -1), grid());
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("CHAR");
    expect(r.conflicts).toEqual([{ x: 3, y: 0, reason: "CHAR" }]);
  });

  it("与已有诗句完全重合被拒", () => {
    const r = checkPlacement(L("x", "白日依山尽", "h", 0, 0), grid());
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("DUPLICATE");
  });

  it("反向回文占用相同格子也算完全重合", () => {
    const g = buildGrid([L("a", "上海自来水来自海上", "h", 0, 0)]);
    expect(checkPlacement(L("x", "上海自来水来自海上", "hr", 8, 0), g).reason).toBe("DUPLICATE");
  });

  it("同向部分重合（同字）可以：未解忆长安 + 长安一片月", () => {
    const g = buildGrid([L("a", "未解忆长安", "h", 0, 0)]);
    const r = checkPlacement(L("x", "长安一片月", "h", 3, 0), g);
    expect(r.ok).toBe(true);
    expect(r.shares).toEqual([
      { x: 3, y: 0 },
      { x: 4, y: 0 },
    ]);
  });

  it("同向部分重合但字不同被拒", () => {
    expect(checkPlacement(L("x", "山高", "h", 3, 0), grid()).reason).toBe("CHAR");
  });

  it("同向首尾相接可以", () => {
    expect(checkPlacement(L("x", "黄河", "h", 5, 0), grid()).ok).toBe(true);
    expect(checkPlacement(L("x", "黄河", "h", -2, 0), grid()).ok).toBe(true);
  });

  it("整句落在已有诗句之内被拒", () => {
    expect(checkPlacement(L("x", "依山", "h", 2, 0), grid()).reason).toBe("CONTAINED");
    expect(checkPlacement(L("x", "白日", "h", 0, 0), grid()).reason).toBe("CONTAINED");
    // 反向也算：“山依”从右到左落在“依山”两格上
    expect(checkPlacement(L("x", "山依", "hr", 3, 0), grid()).reason).toBe("CONTAINED");
  });

  it("移动自己时不受自己旧位置的包含限制", () => {
    expect(checkPlacement(L("a", "白日依山尽", "h", 0, 0), grid(), "a").ok).toBe(true);
  });

  it("包含整句并向外延伸可以", () => {
    expect(checkPlacement(L("x", "白日依山尽头", "h", 0, 0), grid()).ok).toBe(true);
  });

  it("与多句在多处重合可以", () => {
    const g = buildGrid([L("v1", "依靠", "v", 0, 3), L("v2", "山高", "v", 1, 3)]);
    const r = checkPlacement(L("x", "依山", "h", 0, 3), g);
    expect(r.ok).toBe(true);
    expect(r.newCells).toBe(0);
  });

  it("竖句紧贴横句端点（异向）可以", () => {
    expect(checkPlacement(L("x", "黄河", "v", 5, 0), grid()).ok).toBe(true);
  });

  it("平行贴邻可以", () => {
    expect(checkPlacement(L("x", "黄河入海流", "h", 0, 1), grid()).ok).toBe(true);
  });

  it("从右到左：首字在 (x, y)，依次向左", () => {
    // “山尽”反向放：山在 (3,0)，尽在 (2,0) —— 与“依”冲突
    expect(checkPlacement(L("x", "山尽", "hr", 3, 0), grid()).reason).toBe("CHAR");
    // “云尽”反向放：云在 (5,0)，尽在 (4,0) —— 与原句共用“尽”
    const r = checkPlacement(L("x", "云尽", "hr", 5, 0), grid());
    expect(r.ok).toBe(true);
    expect(r.shares).toEqual([{ x: 4, y: 0 }]);
  });

  it("从下到上交叉", () => {
    // “山青”从下到上：山在 (3,0)，青在 (3,-1)
    const r = checkPlacement(L("x", "山青", "vr", 3, 0), grid());
    expect(r.ok).toBe(true);
    expect(r.shares).toEqual([{ x: 3, y: 0 }]);
  });

  it("无限盘可以跨过旧边界，仍检查坐标范围内的每个字", () => {
    expect(checkPlacement(L("x", "黄河", "h", 2000, -3000), grid()).ok).toBe(true);
    expect(checkPlacement(L("x", "黄河", "h", MAX_COORDINATE, 9), grid()).reason).toBe("BOUNDS");
  });

  it("移动时忽略自身旧位置", () => {
    const g = grid();
    // 右移一格：与旧位置同向重叠，但旧位置是自己
    expect(checkPlacement(L("a", "白日依山尽", "h", 1, 0), g, "a").ok).toBe(true);
    // 原地不动视为无新格
    expect(checkPlacement(L("a", "白日依山尽", "h", 0, 0), g, "a").ok).toBe(true);
  });

  it("同一句内重复字可多次交叉", () => {
    const g = buildGrid([L("v1", "人间", "v", 0, 0), L("v2", "人生", "v", 2, 0)]);
    const r = checkPlacement(L("x", "人面人", "h", 0, 0), g);
    expect(r.ok).toBe(true);
    expect(r.shares.length).toBe(2);
  });

  it("删除后共享格保留另一句", () => {
    const v = L("v", "青山", "v", 3, -1);
    const g = grid();
    addToGrid(g, v);
    removeFromGrid(g, base);
    expect(g.get("3,0")).toEqual({ ch: "山", ids: ["v"] });
    expect(g.get("0,0")).toBeUndefined();
  });
});

describe("固定诗盘", () => {
  it.each([
    ["h", 2, 2, 3, 2, 4, 2],
    ["hr", 1, 2, 0, 2, -1, 2],
    ["v", 3, 1, 3, 2, 3, 3],
    ["vr", 3, 1, 3, 0, 3, -1],
  ] as const)("方向 %s 按码点判断末字贴边和越界", (direction, x, y, startX, startY, badX, badY) => {
    const size = { width: 4, height: 3 };
    const check = (column: number, row: number) =>
      checkPlacement(L("a", "𠮷月", direction, column, row), new Map(), undefined, size);
    expect(check(x, y).ok).toBe(true);
    expect(check(startX, startY).conflicts).toEqual([{ x: badX, y: badY, reason: "BOUNDS" }]);
  });
});

describe("改变方向", () => {
  it("以第 i 个字为支点换轴", () => {
    expect(rotateAround({ o: "h", x: 0, y: 0 }, 2)).toEqual({ o: "v", x: 2, y: -2 });
    expect(rotateAround({ o: "v", x: 2, y: -2 }, 2)).toEqual({ o: "h", x: 0, y: 0 });
    expect(rotateAround({ o: "hr", x: 4, y: 0 }, 1)).toEqual({ o: "vr", x: 3, y: 1 });
  });
  it("以第 i 个字为支点反向，支点格不动", () => {
    // 横排 0..4，拿着第 2 个字（x=2）反向：首字到 x=4，向左排
    expect(reorient({ o: "h", x: 0, y: 0 }, 2, "hr")).toEqual({ o: "hr", x: 4, y: 0 });
    expect(reorient({ o: "v", x: 0, y: 0 }, 0, "vr")).toEqual({ o: "vr", x: 0, y: 0 });
  });
  it("反向句的包围盒", () => {
    expect(lineBounds({ text: "白日依山尽", o: "hr", x: 4, y: 0 })).toEqual({ x0: 0, y0: 0, x1: 4, y1: 0 });
    expect(lineBounds({ text: "白日", o: "vr", x: 0, y: 0 })).toEqual({ x0: 0, y0: -1, x1: 0, y1: 0 });
  });
});
