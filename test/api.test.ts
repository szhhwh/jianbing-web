import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { ServerMsg } from "../shared/protocol";

const BASE = "https://jianbing.test";

async function api(path: string, opts: { method?: string; body?: unknown; cookie?: string } = {}) {
  const res = await exports.default.fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body ? "POST" : "GET"),
    headers: {
      "Content-Type": "application/json",
      Origin: BASE,
      "CF-Connecting-IP": `10.0.0.${n}`,
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const setCookie = res.headers.get("Set-Cookie");
  const cookie = setCookie?.match(/jb_session=([^;]*)/)?.[0];
  return { status: res.status, data: (await res.json()) as any, cookie };
}

let n = 0;
async function newUser() {
  const username = `user${++n}_${Math.random().toString(36).slice(2, 6)}`;
  const r = await api("/api/auth/register", { body: { username, password: "password123" } });
  expect(r.status).toBe(200);
  return { cookie: r.cookie!, id: r.data.user.id as string, username, recoveryCode: r.data.recoveryCode as string };
}

class Client {
  msgs: ServerMsg[] = [];
  waiters: Array<() => void> = [];
  constructor(public ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      this.msgs.push(JSON.parse(e.data as string));
      this.waiters.splice(0).forEach((w) => w());
    });
  }
  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }
  async next<T extends ServerMsg["t"]>(t: T, pred: (m: any) => boolean = () => true): Promise<Extract<ServerMsg, { t: T }>> {
    for (let i = 0; i < 100; i++) {
      const idx = this.msgs.findIndex((m) => m.t === t && pred(m));
      if (idx >= 0) return this.msgs.splice(idx, 1)[0] as any;
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 50);
      });
    }
    throw new Error(`timeout waiting for ${t}`);
  }
}

async function connect(roomId: string, cookie: string, lastSeq: number | null = null) {
  const res = await exports.default.fetch(`${BASE}/api/rooms/${roomId}/ws`, {
    headers: { Upgrade: "websocket", Cookie: cookie, Origin: BASE },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const c = new Client(ws);
  c.send({ t: "hello", lastSeq });
  return c;
}

async function setupRoom() {
  const owner = await newUser();
  const r = await api("/api/rooms", { body: { name: "测试房" }, cookie: owner.cookie });
  expect(r.status).toBe(200);
  const roomId = r.data.room.id as string;
  const info = await api(`/api/rooms/${roomId}`, { cookie: owner.cookie });
  return { owner, roomId, invite: info.data.room.inviteCode as string };
}

describe("账号", () => {
  it("注册、登录、恢复码重置密码", async () => {
    const u = await newUser();
    expect((await api("/api/me", { cookie: u.cookie })).data.user.username).toBe(u.username);
    expect((await api("/api/auth/login", { body: { username: u.username, password: "wrong-pass" } })).status).toBe(401);
    const ok = await api("/api/auth/login", { body: { username: u.username.toUpperCase(), password: "password123" } });
    expect(ok.status).toBe(200);
    const rec = await api("/api/auth/recover", {
      body: { username: u.username, recoveryCode: u.recoveryCode.toLowerCase(), newPassword: "newpassword1" },
    });
    expect(rec.status).toBe(200);
    expect(rec.data.recoveryCode).not.toBe(u.recoveryCode);
    // 旧会话被清除
    expect((await api("/api/me", { cookie: u.cookie })).data.user).toBeNull();
    expect((await api("/api/auth/login", { body: { username: u.username, password: "newpassword1" } })).status).toBe(200);
  });

  it("重复用户名被拒", async () => {
    const u = await newUser();
    const r = await api("/api/auth/register", { body: { username: u.username, password: "password123" } });
    expect(r.status).toBe(409);
  });

  it("跨站请求被拒", async () => {
    const res = await exports.default.fetch(`${BASE}/api/auth/logout`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });
});

describe("房间与联机", () => {
  it("加入、列表、放置、冲突、广播", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const guest = await newUser();

    expect((await api(`/api/rooms/${roomId}/join`, { body: { code: "bad" }, cookie: guest.cookie })).status).toBe(403);
    const pv = await api(`/api/rooms/${roomId}/preview?c=${invite}`, { cookie: guest.cookie });
    expect(pv.data.name).toBe("测试房");
    expect((await api(`/api/rooms/${roomId}/join`, { body: { code: invite }, cookie: guest.cookie })).status).toBe(200);

    const lists = await api("/api/rooms", { cookie: guest.cookie });
    expect(lists.data.joined.map((r: any) => r.id)).toContain(roomId);
    expect((await api("/api/rooms", { cookie: owner.cookie })).data.owned[0].id).toBe(roomId);

    const a = await connect(roomId, owner.cookie);
    const b = await connect(roomId, guest.cookie);
    const wa = await a.next("welcome");
    expect(wa.full).toBe(true);
    expect(wa.me.role).toBe("owner");
    await b.next("welcome");

    a.send({ t: "op", opId: "op1", op: { kind: "place", text: "白日依山尽，", o: "h", x: 0, y: 0 } });
    const ack = await a.next("ack", (m) => m.opId === "op1");
    expect(ack.line.text).toBe("白日依山尽");
    const ev = await b.next("ops");
    expect(ev.events[0].line.id).toBe(ack.line.id);

    // 冲突
    b.send({ t: "op", opId: "op2", op: { kind: "place", text: "青水", o: "v", x: 3, y: -1 } });
    const rej = await b.next("reject", (m) => m.opId === "op2");
    expect(rej.reason).toBe("CHAR");
    // 交叉
    b.send({ t: "op", opId: "op3", op: { kind: "place", text: "青山", o: "v", x: 3, y: -1 } });
    const ack3 = await b.next("ack", (m) => m.opId === "op3");

    // 幂等：同一 opId 重发不会产生新句子
    b.send({ t: "op", opId: "op3", op: { kind: "place", text: "青山", o: "v", x: 3, y: -1 } });
    const dup = await b.next("ack", (m) => m.opId === "op3");
    expect(dup.seq).toBe(ack3.seq);

    // 成员不能删除房主的句子
    b.send({ t: "op", opId: "op4", op: { kind: "delete", lineId: ack.line.id, baseVersion: 1 } });
    expect((await b.next("reject", (m) => m.opId === "op4")).reason).toBe("FORBIDDEN");

    // 房主移动自己的句子，版本校验
    a.send({ t: "op", opId: "op5", op: { kind: "move", lineId: ack.line.id, baseVersion: 1, o: "h", x: 0, y: 10 } });
    const ack5 = await a.next("ack", (m) => m.opId === "op5");
    expect(ack5.line.version).toBe(2);
    a.send({ t: "op", opId: "op6", op: { kind: "delete", lineId: ack.line.id, baseVersion: 1 } });
    expect((await a.next("reject", (m) => m.opId === "op6")).reason).toBe("VERSION_STALE");

    // 删除 + 恢复（撤销）
    a.send({ t: "op", opId: "op7", op: { kind: "delete", lineId: ack.line.id, baseVersion: 2 } });
    const ack7 = await a.next("ack", (m) => m.opId === "op7");
    expect(ack7.line.deleted).toBe(true);
    a.send({ t: "op", opId: "op8", op: { kind: "restore", lineId: ack.line.id, baseVersion: 3 } });
    expect((await a.next("ack", (m) => m.opId === "op8")).line.deleted).toBe(false);

    // 断线重连：增量补发
    const c = await connect(roomId, guest.cookie, ack3.seq);
    const w = await c.next("welcome");
    expect(w.full).toBe(false);
    const missed = await c.next("ops");
    expect(missed.events.map((e) => e.seq)).toEqual([ack5.seq, ack7.seq, ack7.seq + 1]);

    // 全量快照只含未删除的句子
    const d = await connect(roomId, guest.cookie, null);
    const wd = await d.next("welcome");
    expect(wd.lines.length).toBe(2);
    [a, b, c, d].forEach((x) => x.ws.close());
  });

  it("反向排布、同向重合与完全重合", async () => {
    const { owner, roomId } = await setupRoom();
    const a = await connect(roomId, owner.cookie);
    await a.next("welcome");
    a.send({ t: "op", opId: "r1", op: { kind: "place", text: "未解忆长安", o: "h", x: 0, y: 0 } });
    const l1 = (await a.next("ack", (m) => m.opId === "r1")).line;
    // 同向在“长安”处重合
    a.send({ t: "op", opId: "r2", op: { kind: "place", text: "长安一片月", o: "h", x: 3, y: 0 } });
    await a.next("ack", (m) => m.opId === "r2");
    // 完全重合被拒
    a.send({ t: "op", opId: "r3", op: { kind: "place", text: "未解忆长安", o: "h", x: 0, y: 0 } });
    expect((await a.next("reject", (m) => m.opId === "r3")).reason).toBe("DUPLICATE");
    // 整句落在旧句之内被拒
    a.send({ t: "op", opId: "r3b", op: { kind: "place", text: "忆长", o: "h", x: 2, y: 0 } });
    expect((await a.next("reject", (m) => m.opId === "r3b")).reason).toBe("CONTAINED");
    // 等令牌桶回填（每秒 3 次，突发 6 次）
    await new Promise((r) => setTimeout(r, 800));
    // 从下到上：“月明”的“月”落在 (7,0)
    a.send({ t: "op", opId: "r4", op: { kind: "place", text: "月明", o: "vr", x: 7, y: 0 } });
    expect((await a.next("ack", (m) => m.opId === "r4")).line.o).toBe("vr");
    // 移动并反向：从右到左
    a.send({ t: "op", opId: "r5", op: { kind: "move", lineId: l1.id, baseVersion: 1, o: "hr", x: 8, y: 2 } });
    expect((await a.next("ack", (m) => m.opId === "r5")).line.o).toBe("hr");
    // 非法方向被忽略：随后同位置的合法放置不会被判为完全重合
    a.send({ t: "op", opId: "r6", op: { kind: "place", text: "春风", o: "x", x: 0, y: 9 } });
    a.send({ t: "op", opId: "r7", op: { kind: "place", text: "春风", o: "h", x: 0, y: 9 } });
    await a.next("ack", (m) => m.opId === "r7");
    // 重连后方向保留
    const b = await connect(roomId, owner.cookie);
    const w = await b.next("welcome");
    expect(w.lines.find((l) => l.id === l1.id)!.o).toBe("hr");
    a.ws.close();
    b.ws.close();
  });

  it("改字：同位置换文字，冲突则拒绝", async () => {
    const { owner, roomId } = await setupRoom();
    const a = await connect(roomId, owner.cookie);
    await a.next("welcome");
    a.send({ t: "op", opId: "e1", op: { kind: "place", text: "白日依山尽", o: "h", x: 0, y: 0 } });
    const l1 = (await a.next("ack", (m) => m.opId === "e1")).line;
    a.send({ t: "op", opId: "e2", op: { kind: "place", text: "青山", o: "v", x: 3, y: -1 } });
    await a.next("ack", (m) => m.opId === "e2");
    // “山”被竖句共用，改成“白日依水尽”会冲突
    a.send({ t: "op", opId: "e3", op: { kind: "move", lineId: l1.id, baseVersion: 1, o: "h", x: 0, y: 0, text: "白日依水尽" } });
    expect((await a.next("reject", (m) => m.opId === "e3")).reason).toBe("CHAR");
    a.send({ t: "op", opId: "e4", op: { kind: "move", lineId: l1.id, baseVersion: 1, o: "h", x: 0, y: 0, text: "白云依山远，" } });
    const ack = await a.next("ack", (m) => m.opId === "e4");
    expect(ack.line.text).toBe("白云依山远");
    expect(ack.line.version).toBe(2);
    // 文字与位置都不变被拒
    a.send({ t: "op", opId: "e5", op: { kind: "move", lineId: l1.id, baseVersion: 2, o: "h", x: 0, y: 0, text: "白云依山远" } });
    expect((await a.next("reject", (m) => m.opId === "e5")).reason).toBe("BAD_STATE");
    // 重连后全量快照中是新文字
    const b = await connect(roomId, owner.cookie);
    const w = await b.next("welcome");
    expect(w.lines.find((l) => l.id === l1.id)!.text).toBe("白云依山远");
    a.ws.close();
    b.ws.close();
  });

  it("锁定房间后成员不能放置", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const guest = await newUser();
    await api(`/api/rooms/${roomId}/join`, { body: { code: invite }, cookie: guest.cookie });
    expect((await api(`/api/rooms/${roomId}`, { method: "PATCH", body: { locked: true }, cookie: guest.cookie })).status).toBe(403);
    expect((await api(`/api/rooms/${roomId}`, { method: "PATCH", body: { locked: true }, cookie: owner.cookie })).status).toBe(200);
    const b = await connect(roomId, guest.cookie);
    await b.next("welcome");
    b.send({ t: "op", opId: "x1", op: { kind: "place", text: "春风", o: "h", x: 0, y: 0 } });
    expect((await b.next("reject")).reason).toBe("LOCKED");
    b.ws.close();
  });

  it("非成员连接被拒；踢人后断开", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const stranger = await newUser();
    const s = await connect(roomId, stranger.cookie);
    expect((await s.next("closed")).reason).toBe("not_member");

    const guest = await newUser();
    await api(`/api/rooms/${roomId}/join`, { body: { code: invite }, cookie: guest.cookie });
    const g = await connect(roomId, guest.cookie);
    await g.next("welcome");
    expect((await api(`/api/rooms/${roomId}/kick`, { body: { userId: guest.id }, cookie: owner.cookie })).status).toBe(200);
    expect((await g.next("closed")).reason).toBe("kicked");
    expect((await api("/api/rooms", { cookie: guest.cookie })).data.joined.length).toBe(0);
  });

  it("删除房间：需确认房间名，可恢复", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const guest = await newUser();
    await api(`/api/rooms/${roomId}/join`, { body: { code: invite }, cookie: guest.cookie });
    const g = await connect(roomId, guest.cookie);
    await g.next("welcome");

    expect((await api(`/api/rooms/${roomId}`, { method: "DELETE", body: { confirmName: "测试房" }, cookie: guest.cookie })).status).toBe(403);
    expect((await api(`/api/rooms/${roomId}`, { method: "DELETE", body: { confirmName: "错" }, cookie: owner.cookie })).status).toBe(400);
    expect((await api(`/api/rooms/${roomId}`, { method: "DELETE", body: { confirmName: "测试房" }, cookie: owner.cookie })).status).toBe(200);
    expect((await g.next("closed")).reason).toBe("deleted");

    let lists = await api("/api/rooms", { cookie: owner.cookie });
    expect(lists.data.owned.length).toBe(0);
    expect(lists.data.deleted[0].id).toBe(roomId);
    expect((await api("/api/rooms", { cookie: guest.cookie })).data.joined.length).toBe(0);

    expect((await api(`/api/rooms/${roomId}/restore`, { body: {}, cookie: owner.cookie })).status).toBe(200);
    lists = await api("/api/rooms", { cookie: owner.cookie });
    expect(lists.data.owned[0].id).toBe(roomId);
    const again = await connect(roomId, guest.cookie);
    expect((await again.next("welcome")).full).toBe(true);
    again.ws.close();
  });
});
