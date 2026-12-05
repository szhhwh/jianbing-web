import { describe, expect, it } from "vitest";
import {
  addToGrid,
  buildGrid,
  checkPlacement,
  normalizeText,
  removeFromGrid,
  rotateAround,
  type LineGeom,
} from "../shared/rules";

const L = (id: string, text: string, o: "h" | "v", x: number, y: number): LineGeom => ({ id, text, o, x, y });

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

  it("原位重复放置被拒（同向重叠）", () => {
    const r = checkPlacement(L("x", "白日依山尽", "h", 0, 0), grid());
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("SAME_DIR");
  });

  it("同向部分重叠被拒", () => {
    const r = checkPlacement(L("x", "山尽头", "h", 3, 0), grid());
    expect(r.reason).toBe("SAME_DIR");
  });

  it("同向首尾相接被拒", () => {
    expect(checkPlacement(L("x", "黄河", "h", 5, 0), grid()).reason).toBe("END_TO_END");
    expect(checkPlacement(L("x", "黄河", "h", -2, 0), grid()).reason).toBe("END_TO_END");
  });

  it("同向隔一格可以", () => {
    expect(checkPlacement(L("x", "黄河", "h", 6, 0), grid()).ok).toBe(true);
  });

  it("竖句紧贴横句端点（异向）可以", () => {
    expect(checkPlacement(L("x", "黄河", "v", 5, 0), grid()).ok).toBe(true);
  });

  it("平行贴邻可以", () => {
    expect(checkPlacement(L("x", "黄河入海流", "h", 0, 1), grid()).ok).toBe(true);
  });

  it("越界", () => {
    expect(checkPlacement(L("x", "黄河", "h", 2000, 9), grid()).reason).toBe("BOUNDS");
  });

  it("移动时忽略自身旧位置", () => {
    const g = grid();
    // 右移一格：与旧位置同向重叠，但旧位置是自己
    expect(checkPlacement(L("a", "白日依山尽", "h", 1, 0), g, "a").ok).toBe(true);
    // 原地不动视为无新格
    expect(checkPlacement(L("a", "白日依山尽", "h", 0, 0), g, "a").ok).toBe(true);
  });

  it("全部都是共享格时被拒（无新格）", () => {
    // 先放两条竖句，使横句“依山”的每个字都已被竖句占用
    const g = buildGrid([L("v1", "依靠", "v", 0, 3), L("v2", "山高", "v", 1, 3)]);
    const r = checkPlacement(L("x", "依山", "h", 0, 3), g);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("NO_NEW_CELL");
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
    expect(g.get("3,0")).toEqual({ ch: "山", v: "v" });
    expect(g.get("0,0")).toBeUndefined();
  });
});

describe("rotateAround", () => {
  it("以第 i 个字为支点", () => {
    expect(rotateAround({ o: "h", x: 0, y: 0 }, 2)).toEqual({ o: "v", x: 2, y: -2 });
    expect(rotateAround({ o: "v", x: 2, y: -2 }, 2)).toEqual({ o: "h", x: 0, y: 0 });
  });
});
