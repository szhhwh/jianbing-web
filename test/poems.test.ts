import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { token } from "../worker/poems";

const BASE = "https://jianbing.test";

const POEMS: Array<[string, string, string[]]> = [
  ["静夜思", "李白", ["床前明月光", "疑是地上霜", "举头望明月", "低头思故乡"]],
  ["月下独酌", "李白", ["花间一壶酒", "独酌无相亲", "举杯邀明月", "对影成三人"]],
  ["山居秋暝", "王维", ["明月松间照", "清泉石上流"]],
  ["春晓", "孟浩然", ["春眠不觉晓", "处处闻啼鸟", "夜来风雨声", "花落知多少"]],
];

async function seed() {
  let lineId = 0;
  const stmts: D1PreparedStatement[] = [];
  POEMS.forEach(([title, author, lines], i) => {
    stmts.push(env.POEMS.prepare(`INSERT INTO poems VALUES (?, ?, ?, '唐', 'test')`).bind(i + 1, title, author));
    lines.forEach((text, seq) => {
      lineId++;
      stmts.push(env.POEMS.prepare(`INSERT INTO poem_lines VALUES (?, ?, ?, ?)`).bind(lineId, i + 1, seq, text));
      stmts.push(
        env.POEMS.prepare(`INSERT INTO poem_fts (rowid, chars) VALUES (?, ?)`).bind(lineId, Array.from(text, token).join(" ")),
      );
    });
  });
  await env.POEMS.batch(stmts);
}

let cookie = "";
beforeAll(async () => {
  await seed();
  const res = await exports.default.fetch(`${BASE}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE, "CF-Connecting-IP": "10.9.9.9" },
    body: JSON.stringify({
      username: `poet_${Math.random().toString(36).slice(2, 6)}`,
      password: "password123",
      turnstileToken: "turnstile-valid",
    }),
  });
  cookie = res.headers.get("Set-Cookie")!.match(/jb_session=[^;]*/)![0];
});

async function suggest(q: string, c = "") {
  const res = await exports.default.fetch(
    `${BASE}/api/poems/suggest?q=${encodeURIComponent(q)}&c=${encodeURIComponent(c)}`,
    { headers: { Cookie: cookie } },
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: Array<{ text: string; author: string; title: string }> }).items.map((i) => i.text);
}

describe("诗句提示", () => {
  it("需要登录", async () => {
    const res = await exports.default.fetch(`${BASE}/api/poems/suggest?q=明月`);
    expect(res.status).toBe(401);
  });

  it("连续包含排在前，以输入开头的最靠前", async () => {
    const r = await suggest("明月");
    expect(r[0]).toBe("明月松间照");
    expect(r).toEqual(expect.arrayContaining(["床前明月光", "举头望明月", "举杯邀明月"]));
    expect(r).not.toContain("春眠不觉晓");
  });

  it("不连续的字、夹杂拼音也能匹配", async () => {
    expect((await suggest("床ming月"))[0]).toBe("床前明月光");
    expect((await suggest("举月"))[0]).toBe("举头望明月");
  });

  it("记错一个字时仍能找到", async () => {
    expect(await suggest("床前名月光")).toContain("床前明月光");
  });

  it("接字：必须包含指定的字", async () => {
    const r = await suggest("", "花");
    expect(r.sort()).toEqual(["花落知多少", "花间一壶酒"].sort());
    expect(await suggest("明月", "举")).toEqual(["举头望明月", "举杯邀明月"]);
  });

  it("空输入返回空列表", async () => {
    expect(await suggest("abc")).toEqual([]);
  });
});
