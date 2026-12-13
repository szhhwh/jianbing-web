import { createExecutionContext, evictDurableObject, runDurableObjectAlarm, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { FIRST_ROOM_BOARD, type ServerMsg } from "../shared/protocol";
import worker from "../worker/index";

const BASE = "https://jianbing.test";
const turnstileToken = "turnstile-valid";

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
  const r = await api("/api/auth/register", { body: { username, password: "password123", turnstileToken } });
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
  async next<T extends ServerMsg["t"]>(t: T | T[], pred: (m: any) => boolean = () => true): Promise<Extract<ServerMsg, { t: T }>> {
    for (let i = 0; i < 100; i++) {
      const idx = this.msgs.findIndex((m) => (Array.isArray(t) ? t.some((type) => type === m.t) : m.t === t) && pred(m));
      if (idx >= 0) return this.msgs.splice(idx, 1)[0] as any;
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 50);
      });
    }
    throw new Error(`timeout waiting for ${t}`);
  }
}

async function connect(roomId: string, cookie: string, lastSeq: number | null = null, boardId?: string) {
  const board = boardId ? `?board=${encodeURIComponent(boardId)}` : "";
  const res = await exports.default.fetch(`${BASE}/api/rooms/${roomId}/ws${board}`, {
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

async function failD1Write(operation: "INSERT ON users" | "INSERT ON sessions" | "DELETE ON sessions" | "UPDATE ON sessions" | "UPDATE ON rooms" | "DELETE ON rooms") {
  await env.DB.prepare(`CREATE TRIGGER d1_write_limit BEFORE ${operation} BEGIN
    SELECT RAISE(ABORT, 'Your account has exceeded D1''s free tier daily row write limit.');
  END`).run();
  return () => env.DB.prepare(`DROP TRIGGER d1_write_limit`).run();
}

describe("账号", () => {
  it("账号和房间列表响应禁止缓存", async () => {
    const user = await newUser();
    for (const path of ["/api/me", "/api/rooms"]) {
      const response = await exports.default.fetch(`${BASE}${path}`, { headers: { Cookie: user.cookie } });
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
    const anonymous = await exports.default.fetch(`${BASE}/api/rooms`);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("Cache-Control")).toBe("no-store");
  });

  it("仅公开 Turnstile 站点密钥", async () => {
    const response = await exports.default.fetch(`${BASE}/api/auth/turnstile`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ siteKey: "test-site-key" });
  });

  it.each([
    [undefined, 400],
    ["turnstile-expired", 403],
    ["turnstile-unavailable", 503],
  ] as const)("验证码为 %s 时禁止注册和登录", async (token, status) => {
    const password = "password123";
    const username = `captcha${++n}`;
    const registration = await api("/api/auth/register", { body: { username, password, turnstileToken: token } });
    expect(registration.status).toBe(status);
    expect(registration.cookie).toBeUndefined();
    expect(await env.DB.prepare(`SELECT id FROM users WHERE username = ?`).bind(username).first()).toBeNull();

    const user = await newUser();
    const login = await api("/api/auth/login", {
      body: { username: user.username, password, turnstileToken: token },
    });
    expect(login.status).toBe(status);
    expect(login.cookie).toBeUndefined();
    const sessions = await env.DB.prepare(`SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?`)
      .bind(user.id).first<number>("count");
    expect(sessions).toBe(1);
  });

  it("注册、登录、恢复码重置密码", async () => {
    const u = await newUser();
    expect((await api("/api/me", { cookie: u.cookie })).data.user.username).toBe(u.username);
    expect((await api("/api/auth/login", { body: { username: u.username, password: "wrong-pass", turnstileToken } })).status).toBe(401);
    const ok = await api("/api/auth/login", { body: { username: u.username.toUpperCase(), password: "password123", turnstileToken } });
    expect(ok.status).toBe(200);
    const rec = await api("/api/auth/recover", {
      body: { username: u.username, recoveryCode: u.recoveryCode.toLowerCase(), newPassword: "newpassword1" },
    });
    expect(rec.status).toBe(200);
    expect(rec.data.recoveryCode).not.toBe(u.recoveryCode);
    // 旧会话被清除
    expect((await api("/api/me", { cookie: u.cookie })).data.user).toBeNull();
    expect((await api("/api/auth/login", { body: { username: u.username, password: "newpassword1", turnstileToken } })).status).toBe(200);
  });

  it("重复用户名被拒", async () => {
    const u = await newUser();
    const r = await api("/api/auth/register", { body: { username: u.username, password: "password123", turnstileToken } });
    expect(r.status).toBe(409);
  });

  it("修改用户名沿用注册规则，现有会话、登录和恢复码使用新名称", async () => {
    const user = await newUser();
    const other = await newUser();
    const password = "password123";
    const login = (username: string) => api("/api/auth/login", { body: { username, password, turnstileToken } });
    const secondSession = await login(user.username);
    const rename = (username: string, cookie?: string) => api("/api/me/username", { body: { username }, cookie });

    expect((await rename("春日诗友")).status).toBe(401);
    expect((await rename("不合 规则", user.cookie)).status).toBe(400);
    expect((await rename(other.username.toUpperCase(), user.cookie)).status).toBe(409);
    expect((await api("/api/me", { cookie: user.cookie })).data.user).toEqual({ id: user.id, username: user.username });

    const username = `𠮷${user.username.padEnd(15, "诗")}`;
    expect((await rename(`${username}诗`, user.cookie)).status).toBe(400);
    const updated = { id: user.id, username };
    expect(await rename(` ${username} `, user.cookie)).toMatchObject({ status: 200, data: { user: updated } });
    expect((await api("/api/me", { cookie: secondSession.cookie })).data.user).toEqual(updated);
    expect((await login(user.username)).status).toBe(401);
    expect((await login(username)).data.user).toEqual(updated);
    expect((await api("/api/auth/recover", {
      body: { username, recoveryCode: user.recoveryCode, newPassword: "springpoems2026" },
    })).data.user).toEqual(updated);
  });

  it("并发抢占同一用户名只允许一个账号成功，账号可以只修改大小写", async () => {
    const first = await newUser();
    const second = await newUser();
    const username = `Renamed_${n}`;
    const rename = (cookie: string, name: string) => api("/api/me/username", { cookie, body: { username: name } });
    const responses = await Promise.all([rename(first.cookie, username), rename(second.cookie, username.toLowerCase())]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);

    const winner = responses[0].status === 200 ? first : second;
    expect(await rename(winner.cookie, username.toUpperCase())).toMatchObject({
      status: 200,
      data: { user: { id: winner.id, username: username.toUpperCase() } },
    });
  });

  it("跨站请求被拒", async () => {
    const res = await exports.default.fetch(`${BASE}/api/auth/logout`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });
});

it("用户名同步到现有房间、邀请预览和在线成员，原诗句保留作者身份", async () => {
  const { owner, roomId, invite } = await setupRoom();
  const guest = await newUser();
  const path = `/api/rooms/${roomId}`;
  expect((await api(`${path}/join`, { cookie: guest.cookie, body: { code: invite } })).status).toBe(200);
  const a = await connect(roomId, owner.cookie);
  const b = await connect(roomId, guest.cookie);
  try {
    await a.next("welcome");
    await b.next("welcome");
    a.send({ t: "op", opId: "place-before-rename", op: { kind: "place", text: "春眠不觉晓", o: "h", x: 0, y: 0 } });
    await a.next("ack");

    const rename = await api("/api/me/username", { cookie: owner.cookie, body: { username: `新房主${n}` } });
    expect(rename.status).toBe(200);
    const member = { userId: owner.id, username: rename.data.user.username, role: "owner" };
    for (const client of [a, b]) {
      const message = await client.next("members");
      expect(message.members).toContainEqual(expect.objectContaining(member));
    }
    expect((await api(`${path}/preview?c=${invite}`, { cookie: guest.cookie })).data.ownerName).toBe(member.username);
    expect((await api("/api/rooms", { cookie: guest.cookie })).data.joined).toMatchObject([{ id: roomId, ownerName: member.username }]);

    const again = await connect(roomId, guest.cookie);
    try {
      const snapshot = await again.next("welcome");
      expect(snapshot.members).toContainEqual(expect.objectContaining(member));
      expect(snapshot.lines).toMatchObject([{ text: "春眠不觉晓", authorId: owner.id }]);
    } finally {
      again.ws.close();
    }
  } finally {
    a.ws.close();
    b.ws.close();
  }
});

describe("D1 配额耗尽", () => {
  it.each(["INSERT ON users", "INSERT ON sessions"] as const)("注册写入失败（%s）后可以用同一用户名重试", async (operation) => {
    const username = `retry${++n}`;
    const body = { username, password: "password123", turnstileToken };
    const restore = await failD1Write(operation);
    try {
      const response = await api("/api/auth/register", { body });
      expect(response.status).toBe(503);
      expect(response.data.code).toBe("D1_DAILY_LIMIT");
      expect(response.cookie).toBeUndefined();
      expect(await env.DB.prepare(`SELECT id FROM users WHERE username = ?`).bind(username).first()).toBeNull();
    } finally {
      await restore();
    }
    expect((await api("/api/auth/register", { body })).status).toBe(200);
  });

  it("创建新会话失败时保留原密码、恢复码和会话", async () => {
    const u = await newUser();
    const newPassword = "newpassword1";
    const recover = { username: u.username, recoveryCode: u.recoveryCode, newPassword };
    const restore = await failD1Write("INSERT ON sessions");
    try {
      expect((await api("/api/me/password", { cookie: u.cookie, body: { oldPassword: "password123", newPassword } })).status).toBe(503);
      expect((await api("/api/auth/recover", { body: recover })).status).toBe(503);
      expect((await api("/api/me", { cookie: u.cookie })).data.user.id).toBe(u.id);
    } finally {
      await restore();
    }
    expect((await api("/api/auth/login", { body: { username: u.username, password: "password123", turnstileToken } })).status).toBe(200);
    expect((await api("/api/auth/recover", { body: recover })).status).toBe(200);
  });

  it("续期失败时有效会话仍可读取，退出失败时保留 Cookie", async () => {
    const u = await newUser();
    await env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE user_id = ?`).bind(Date.now() + 60_000, u.id).run();
    const allowRenewal = await failD1Write("UPDATE ON sessions");
    try {
      const response = await api("/api/me", { cookie: u.cookie });
      expect(response.data.user.id).toBe(u.id);
      expect(response.cookie).toBeUndefined();
    } finally {
      await allowRenewal();
    }
    const allowLogout = await failD1Write("DELETE ON sessions");
    try {
      const response = await api("/api/auth/logout", { cookie: u.cookie, body: {} });
      expect(response.status).toBe(503);
      expect(response.cookie).toBeUndefined();
      expect((await api("/api/me", { cookie: u.cookie })).data.user.id).toBe(u.id);
    } finally {
      await allowLogout();
    }
    expect((await api("/api/auth/logout", { cookie: u.cookie, body: {} })).status).toBe(200);
    expect((await api("/api/me", { cookie: u.cookie })).data.user).toBeNull();
  });

  it("主库读配额和诗词库故障返回 503，既不是退出登录也不是空搜索结果", async () => {
    const { owner, roomId } = await setupRoom();
    const ctx = createExecutionContext();
    const limited = () => {
      throw new Error("D1_ERROR", { cause: new Error("Your account has exceeded D1's free tier daily row read limit.") });
    };
    const DB = { prepare: limited } as unknown as D1Database;
    const headers = { Cookie: owner.cookie };
    for (const path of ["/api/me", "/api/rooms", `/api/rooms/${roomId}/ws`]) {
      const request = new Request(`${BASE}${path}`, { headers: { ...headers, ...(path.endsWith("/ws") ? { Upgrade: "websocket" } : {}) } });
      const response = await worker.fetch(request, { ...env, DB }, ctx);
      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
      expect(await response.json()).toMatchObject({ code: "D1_DAILY_LIMIT" });
    }
    const path = "/api/poems/suggest?q=花舟海";
    const POEMS = { prepare: env.POEMS.prepare.bind(env.POEMS), batch: limited } as unknown as D1Database;
    const response = await worker.fetch(new Request(`${BASE}${path}`, { headers }), { ...env, POEMS }, ctx);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "D1_DAILY_LIMIT" });
    expect((await api(path, { cookie: owner.cookie })).status).toBe(200);
  });

  it("成员索引恢复后向在线客户端补发用户名", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const guest = await newUser();
    const viewer = await connect(roomId, owner.cookie);
    const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
    try {
      await viewer.next("welcome");
      const username = `新诗友${n}`;
      const restore = await failD1Write("UPDATE ON rooms");
      try {
        const joined = await api(`/api/rooms/${roomId}/join`, { cookie: guest.cookie, body: { code: invite } });
        expect(joined).toMatchObject({ status: 200, data: { warning: expect.any(String) } });
        const memberBeforeRename = await viewer.next("members");
        expect(memberBeforeRename.members).toContainEqual(expect.objectContaining({ userId: guest.id, username: guest.username }));
        expect(await env.DB.prepare(`SELECT user_id FROM room_members WHERE room_id = ? AND user_id = ?`)
          .bind(roomId, guest.id).first()).toBeNull();

        const ctx = createExecutionContext();
        const rename = await worker.fetch(new Request(`${BASE}/api/me/username`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: BASE, Cookie: guest.cookie },
          body: JSON.stringify({ username }),
        }), env, ctx);
        expect(rename.status).toBe(200);
        await waitOnExecutionContext(ctx);
      } finally {
        await restore();
      }

      await runInDurableObject(stub, (_, state) => {
        state.storage.sql.exec(`UPDATE meta SET value = '0' WHERE key = 'index_retry_at'`);
      });
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      const updated = await viewer.next("members");
      expect(updated.members).toContainEqual(expect.objectContaining({ userId: guest.id, username }));
    } finally {
      viewer.ws.close();
    }
  });

  it("D1 写入受限时删除和恢复仍立即生效，闹钟补齐索引", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const guest = await newUser();
    const other = await newUser();
    const path = `/api/rooms/${roomId}`;
    const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
    const indexedRoom = () => env.DB.prepare(`SELECT deleted_at, purge_at FROM rooms WHERE id = ?`).bind(roomId).first();
    const retryIndex = async () => {
      await runInDurableObject(stub, (_, state) => {
        state.storage.sql.exec(`UPDATE meta SET value = '0' WHERE key = 'index_retry_at'`);
      });
      await evictDurableObject(stub);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    };
    expect((await api(`${path}/join`, { cookie: other.cookie, body: { code: invite } })).status).toBe(200);
    const deleting = { cookie: owner.cookie, method: "DELETE", body: { confirmName: "改名后的房间" } };
    let purgeAt: number;
    const restore = await failD1Write("UPDATE ON rooms");
    try {
      for (const response of [
        await api(`${path}/join`, { cookie: guest.cookie, body: { code: invite } }),
        await api(path, { cookie: owner.cookie, method: "PATCH", body: { name: "改名后的房间" } }),
        await api(`${path}/kick`, { cookie: owner.cookie, body: { userId: other.id } }),
      ]) {
        expect(response.status).toBe(200);
        expect(response.data.warning).toContain("房间列表暂时未同步");
      }
      expect((await api("/api/rooms", { cookie: other.cookie })).data.joined).toEqual([]);
      const [first, second] = await Promise.all([api(path, deleting), api(path, deleting)]);
      purgeAt = first.data.purgeAt;
      expect(first).toMatchObject({ status: 200, data: { ok: true, purgeAt: expect.any(Number) } });
      expect(second.data).toEqual({ ok: true, purgeAt });
      expect(await indexedRoom()).toEqual({ deleted_at: null, purge_at: null });
      await evictDurableObject(stub);
      expect((await api(path, { cookie: owner.cookie })).status).toBe(410);
      expect((await api("/api/rooms", { cookie: owner.cookie })).data).toMatchObject({
        owned: [],
        deleted: [{ id: roomId, name: "改名后的房间", memberCount: 2, purgeAt }],
      });
      expect((await api("/api/rooms", { cookie: other.cookie })).data).toEqual({ owned: [], joined: [], deleted: [] });
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await runInDurableObject(stub, (_, state) => state.storage.getAlarm())).toBeGreaterThan(Date.now());
    } finally {
      await restore();
    }
    await retryIndex();
    expect(await indexedRoom()).toEqual({ deleted_at: expect.any(Number), purge_at: purgeAt });

    const allowRestoreSync = await failD1Write("UPDATE ON rooms");
    try {
      const response = await api(`${path}/restore`, { cookie: owner.cookie, body: {} });
      expect(response).toMatchObject({ status: 200, data: { ok: true } });
      expect(await indexedRoom()).toEqual({ deleted_at: expect.any(Number), purge_at: purgeAt });
      await evictDurableObject(stub);
      expect((await api(path, { cookie: guest.cookie })).status).toBe(200);
      expect((await api("/api/rooms", { cookie: owner.cookie })).data).toMatchObject({
        owned: [{ id: roomId, deletedAt: null, purgeAt: null }],
        deleted: [],
      });
      expect((await api("/api/rooms", { cookie: guest.cookie })).data.joined[0].id).toBe(roomId);
      expect((await api("/api/rooms", { cookie: other.cookie })).data.joined).toEqual([]);
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect(await indexedRoom()).toEqual({ deleted_at: expect.any(Number), purge_at: purgeAt });
    } finally {
      await allowRestoreSync();
    }
    await retryIndex();
    expect(await indexedRoom()).toEqual({ deleted_at: null, purge_at: null });
  });

  it("房间到期时清除内容，D1 清理失败后仍可补删索引", async () => {
    const { owner, roomId } = await setupRoom();
    const path = `/api/rooms/${roomId}`;
    expect((await api(path, { cookie: owner.cookie, method: "DELETE", body: { confirmName: "测试房" } })).status).toBe(200);
    const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec(`UPDATE meta SET value = ? WHERE key = 'purge_at'`, String(Date.now() - 1000));
    });
    await evictDurableObject(stub);
    expect((await api("/api/rooms", { cookie: owner.cookie })).data).toEqual({ owned: [], joined: [], deleted: [] });
    const restore = await failD1Write("DELETE ON rooms");
    try {
      expect(await runDurableObjectAlarm(stub)).toBe(true);
      expect((await api(`${path}/restore`, { cookie: owner.cookie, body: {} })).status).toBe(404);
      const count = await runInDurableObject(stub, (_, state) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM boards`).one().n);
      expect(count).toBe(0);
      expect(await env.DB.prepare(`SELECT id FROM rooms WHERE id = ?`).bind(roomId).first()).toBeTruthy();
      expect((await api("/api/rooms", { cookie: owner.cookie })).data).toEqual({ owned: [], joined: [], deleted: [] });
    } finally {
      await restore();
    }
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec(`UPDATE meta SET value = '0' WHERE key = 'index_retry_at'`);
    });
    await evictDurableObject(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await env.DB.prepare(`SELECT id FROM rooms WHERE id = ?`).bind(roomId).first()).toBeNull();
  });
});

describe("房间与联机", () => {
  it("房主可启停诗句去重，保留旧句并限制新增、改字和恢复", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const member = await newUser();
    const path = `/api/rooms/${roomId}`;
    await api(`${path}/join`, { cookie: member.cookie, body: { code: invite } });
    const socket = await connect(roomId, member.cookie);
    expect((await socket.next("welcome")).boardState.boards[0].deduplicateLines).toBe(false);
    const patch = (body: unknown, cookie = owner.cookie) =>
      api(`${path}/boards/default`, { method: "PATCH", cookie, body });
    const op = { kind: "place", text: "床前明月光", x: 0, y: 0, o: "h" };
    socket.send({ t: "op", opId: "first", op });
    const first = await socket.next("ack");
    socket.send({ t: "op", opId: "second", op: { ...op, y: 1 } });
    const second = (await socket.next("ack")).line;
    expect((await patch({ deduplicateLines: true }, member.cookie)).status).toBe(403);
    expect((await patch({ deduplicateLines: "false" })).status).toBe(400);
    expect((await patch({ deduplicateLines: true })).status).toBe(200);
    expect((await socket.next("boards")).boardState.boards[0]).toMatchObject({ deduplicateLines: true, lineCount: 2 });
    socket.send({ t: "op", opId: "first", op });
    expect(await socket.next("ack")).toEqual(first);
    socket.send({ t: "op", opId: "more", op: { ...op, text: "床前 明月光。", x: 10, o: "vr" } });
    expect((await socket.next("reject")).reason).toBe("DUPLICATE_TEXT");
    const move = { kind: "move", lineId: second.id, baseVersion: 1, o: "v", x: 10, y: 1 };
    socket.send({ t: "op", opId: "rotate", op: { ...move, text: op.text } });
    expect((await socket.next("ack")).line.version).toBe(2);
    socket.send({ t: "op", opId: "delete", op: { kind: "delete", lineId: second.id, baseVersion: 2 } });
    await socket.next("ack");
    const restore = { kind: "restore", lineId: second.id, baseVersion: 3 };
    socket.send({ t: "op", opId: "restore", op: restore });
    expect((await socket.next("reject")).reason).toBe("DUPLICATE_TEXT");
    await evictDurableObject(env.ROOM.getByName(roomId), { webSockets: "close" });
    const resumed = await connect(roomId, owner.cookie);
    expect((await resumed.next("welcome")).lines).toEqual([first.line]);
    resumed.send({ t: "op", opId: "different", op: { ...op, text: "明月光", y: 3 } });
    const different = (await resumed.next("ack")).line;
    resumed.send({ t: "op", opId: "edit", op: { ...move, lineId: different.id, text: op.text } });
    expect((await resumed.next("reject")).reason).toBe("DUPLICATE_TEXT");
    resumed.send({ t: "op", opId: "remove", op: { kind: "delete", lineId: first.line.id, baseVersion: 1 } });
    await resumed.next("ack");
    resumed.send({ t: "op", opId: "restore-again", op: restore });
    await resumed.next("ack");
    expect((await patch({ name: "自由盘", deduplicateLines: false })).status).toBe(200);
    expect((await resumed.next("boards")).boardState.boards[0]).toMatchObject({ name: "自由盘", deduplicateLines: false });
    resumed.send({ t: "op", opId: "allowed", op });
    await resumed.next("ack");
    resumed.ws.close();
  });

  it("诗句去重随诗盘保存，两个客户端同时提交只接受一次", async () => {
    const { cookie } = await newUser();
    const body = { name: "去重盘", deduplicateLines: true };
    const roomId = (await api("/api/rooms", { cookie, body })).data.room.id;
    const path = `/api/rooms/${roomId}/boards`;
    await api(`${path}/default`, { method: "PATCH", cookie, body: { name: "首盘" } });
    await evictDurableObject(env.ROOM.getByName(roomId), { webSockets: "close" });
    const first = await connect(roomId, cookie);
    const second = await connect(roomId, cookie);
    expect((await first.next("welcome")).boardState.boards[0].deduplicateLines).toBe(true);
    await second.next("welcome");
    const op = { kind: "place", text: "白日依山尽", o: "h", x: 0, y: 0 };
    first.send({ t: "op", opId: "one", op });
    second.send({ t: "op", opId: "two", op: { ...op, y: 1 } });
    const replies = await Promise.all([first, second].map((client) => client.next(["ack", "reject"])));
    expect(replies).toEqual(expect.arrayContaining([expect.objectContaining({ t: "ack" }),
      expect.objectContaining({ t: "reject", reason: "DUPLICATE_TEXT" })]));
    await api(path, { cookie, body });
    const other = (await first.next("boards")).boardState.boards[1];
    expect(other.deduplicateLines).toBe(true);
    await api(`${path}/${other.id}/activate`, { cookie, method: "POST" });
    const active = await connect(roomId, cookie, null, other.id);
    await active.next("welcome");
    active.send({ t: "op", opId: "other", op });
    await active.next("ack");
    first.ws.close();
    second.ws.close();
    active.ws.close();
  });

  it("成员查看非当前盘只读快照，房间与联机连接仍停留在当前盘", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const member = await newUser();
    const outsider = await newUser();
    const path = `/api/rooms/${roomId}`;
    const boards = path + "/boards";
    await api(path + "/join", { cookie: member.cookie, body: { code: invite } });
    const first = await connect(roomId, member.cookie);
    await first.next("welcome");
    const op = { kind: "place", text: "月下独酌", o: "h", x: 0, y: 0 };
    first.send({ t: "op", opId: "original", op });
    const original = (await first.next("ack")).line;
    first.send({ t: "op", opId: "extra", op: { ...op, y: 1 } });
    const extra = (await first.next("ack")).line;
    first.send({ t: "op", opId: "remove", op: { kind: "delete", lineId: extra.id, baseVersion: 1 } });
    await first.next("ack");
    const size = { width: 4, height: 1 };
    await api(boards, { cookie: owner.cookie, body: { name: "小盘", size } });
    const current = (await first.next("boards")).boardState.boards[1];
    expect(current.size).toEqual(size);
    await api(`${boards}/${current.id}/activate`, { cookie: owner.cookie, method: "POST" });
    await first.next("boards");
    const playing = await connect(roomId, member.cookie, null, current.id);
    await playing.next("welcome");
    const view = `${boards}/${FIRST_ROOM_BOARD.id}`;
    expect((await api(view)).status).toBe(401);
    expect((await api(view, { cookie: outsider.cookie })).status).toBe(403);
    expect((await api(`${boards}/missing`, { cookie: member.cookie })).status).toBe(404);
    expect((await api(view, { cookie: member.cookie })).data.lines).toEqual([original]);
    first.send({ t: "op", opId: "forbidden", op: { kind: "delete", lineId: original.id, baseVersion: 1 } });
    expect((await first.next("boards")).boardState.activeBoardId).toBe(current.id);
    playing.send({ t: "op", opId: "outside", op: { ...op, y: 1 } });
    expect((await playing.next("reject")).reason).toBe("BOUNDS");
    playing.send({ t: "op", opId: "active", op: { ...op, text: "床前明月" } });
    expect((await playing.next("ack")).line.text).toBe("床前明月");
    expect((await api(view, { cookie: member.cookie })).data.lines).toEqual([original]);
    expect((await api(path, { cookie: member.cookie })).data.boardState.activeBoardId).toBe(current.id);
    await api(view, { cookie: owner.cookie, method: "DELETE" });
    expect((await api(view, { cookie: member.cookie })).status).toBe(404);
    first.ws.close();
    playing.ws.close();
  });

  it("首盘尺寸不可修改，重启后仍限制放置、旋转、改字和恢复", async () => {
    const owner = await newUser();
    const cookie = owner.cookie;
    const size = { width: 500, height: 500 };
    const created = await api("/api/rooms", { cookie, body: { name: "固定首盘", size } });
    const roomId = created.data.room.id;
    const path = `/api/rooms/${roomId}/boards/${FIRST_ROOM_BOARD.id}`;
    expect((await api(path, { cookie, method: "PATCH", body: { name: "改大小", size: { width: 1, height: 1 } } })).status).toBe(400);
    expect((await api(path, { cookie, method: "PATCH", body: { name: "改名字" } })).status).toBe(200);
    const socket = await connect(roomId, cookie);
    expect((await socket.next("welcome")).boardState.boards[0]).toMatchObject({ name: "改名字", size });
    socket.send({ t: "op", opId: "edge", op: { kind: "place", text: "𠮷月", o: "h", x: 498, y: 499 } });
    const placed = await socket.next("ack");
    await evictDurableObject(env.ROOM.getByName(roomId), { webSockets: "close" });
    const resumed = await connect(roomId, cookie, placed.seq);
    expect(await resumed.next("welcome")).toMatchObject({ full: false, boardState: { boards: [{ size }] } });
    const move = { kind: "move", lineId: placed.line.id, baseVersion: 1, x: 498, y: 499, o: "h" };
    for (const [opId, change] of [["move", { x: 499 }], ["rotate", { o: "v" }], ["edit", { text: "明月光" }]] as const) {
      resumed.send({ t: "op", opId, op: { ...move, ...change } });
      expect((await resumed.next("reject")).reason).toBe("BOUNDS");
    }
    resumed.send({ t: "op", opId: "delete", op: { kind: "delete", lineId: placed.line.id, baseVersion: 1 } });
    await resumed.next("ack");
    resumed.send({ t: "op", opId: "restore", op: { kind: "restore", lineId: placed.line.id, baseVersion: 2 } });
    expect((await resumed.next("ack")).line).toMatchObject({ text: "𠮷月", x: 498, y: 499 });
    resumed.ws.close();
  });

  it("新房间和新诗盘都只接受宽高各为 1 到 500 的整数", async () => {
    const { owner, roomId } = await setupRoom();
    const cookie = owner.cookie;
    const path = `/api/rooms/${roomId}/boards`;
    for (const size of [null, {}, 2, { width: 2 }, { width: 0, height: 1 }, { width: 2, height: 1.5 },
      { width: 501, height: 1 }, { width: 1, height: 501 }, { width: "5", height: 5 }]) {
      for (const endpoint of ["/api/rooms", path]) {
        expect((await api(endpoint, { cookie, body: { name: "无效尺寸", size } })).status).toBe(400);
      }
    }
    expect((await api(path, { cookie, body: { name: "最小", size: { width: 1, height: 1 } } })).status).toBe(201);
    expect((await api(`/api/rooms/${roomId}`, { cookie })).data.boardState.boards).toHaveLength(2);
  });

  it("仅房主可以创建和切换棋盘，广播、撤销和重连按棋盘隔离", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const member = await newUser();
    const path = `/api/rooms/${roomId}`;
    await api(path + "/join", { body: { code: invite }, cookie: member.cookie });
    const a = await connect(roomId, owner.cookie);
    const b = await connect(roomId, member.cookie);
    expect((await a.next("welcome")).boardState).toEqual({
      boards: [{ ...FIRST_ROOM_BOARD, deduplicateLines: false, lineCount: 0, createdAt: expect.any(Number), savedAt: null }],
      activeBoardId: FIRST_ROOM_BOARD.id,
    });
    await b.next("welcome");

    const first = { kind: "place", text: "白日依山尽", o: "h", x: 0, y: 0 };
    const second = { ...first, text: "春眠不觉晓" };
    a.send({ t: "op", opId: "first", op: first });
    const ack1 = await a.next("ack");
    await b.next("ops");
    a.send({ t: "op", opId: "delete-first", op: { kind: "delete", lineId: ack1.line.id, baseVersion: 1 } });
    const deleted = await a.next("ack");
    await b.next("ops");

    expect((await api(path + "/boards", { cookie: member.cookie, body: { name: "私建" } })).status).toBe(403);
    expect((await api(path + "/boards", { cookie: owner.cookie, body: { name: " " } })).status).toBe(400);
    expect((await api(path + "/boards", { cookie: owner.cookie, body: { name: "春诗" } })).status).toBe(201);
    const created = (await b.next("boards")).boardState;
    expect(created.activeBoardId).toBe(FIRST_ROOM_BOARD.id);
    expect(created.boards.map((board) => board.name)).toEqual([FIRST_ROOM_BOARD.name, "春诗"]);
    expect(created.boards[0]).toMatchObject({ lineCount: 0, savedAt: deleted.line.updatedAt });
    expect(created.boards[1]).toMatchObject({ lineCount: 0, createdAt: expect.any(Number), savedAt: null });
    const otherId = created.boards[1].id;
    const activate = (boardId: string, cookie: string) => api(path + "/boards/" + boardId + "/activate", { cookie, method: "POST" });
    expect((await activate(otherId, member.cookie)).status).toBe(403);
    expect((await activate("missing", owner.cookie)).status).toBe(404);
    expect((await activate(otherId, owner.cookie)).status).toBe(200);
    const switched = await a.next("boards", (message) => message.boardState.activeBoardId === otherId);
    expect(switched.boardState.boards).toEqual(created.boards);
    await b.next("boards", (message) => message.boardState.activeBoardId === otherId);

    b.send({ t: "op", opId: "in-flight", op: first });
    await b.next("boards", (message) => message.boardState.activeBoardId === otherId);
    const nextA = await connect(roomId, owner.cookie, null, otherId);
    const nextB = await connect(roomId, member.cookie, null, otherId);
    expect((await nextA.next("welcome")).lines).toEqual([]);
    await nextB.next("welcome");
    nextA.send({ t: "op", opId: "first", op: first });
    expect((await nextA.next("reject")).reason).toBe("BAD_STATE");
    nextA.send({ t: "op", opId: "wrong-restore", op: { kind: "restore", lineId: ack1.line.id, baseVersion: 2 } });
    expect((await nextA.next("reject")).reason).toBe("NOT_FOUND");
    nextA.send({ t: "op", opId: "second", op: second });
    const ack2 = await nextA.next("ack");
    expect((await nextB.next("ops")).events[0].line.text).toBe(second.text);
    expect(a.msgs.some((message) => message.t === "ops")).toBe(false);

    await evictDurableObject(env.ROOM.getByName(roomId), { webSockets: "close" });
    expect((await api(path, { cookie: owner.cookie })).data.boardState.activeBoardId).toBe(otherId);
    const reopened = await connect(roomId, member.cookie, null, otherId);
    expect((await reopened.next("welcome")).lines.map((line) => line.text)).toEqual([second.text]);
    expect((await activate(FIRST_ROOM_BOARD.id, owner.cookie)).status).toBe(200);
    const back = await reopened.next("boards");
    expect(back.boardState.boards).toEqual([
      created.boards[0],
      { ...created.boards[1], lineCount: 1, savedAt: ack2.line.updatedAt },
    ]);

    const again = await connect(roomId, owner.cookie, ack1.seq);
    expect((await again.next("welcome")).full).toBe(false);
    expect((await again.next("ops")).events.map((event) => event.seq)).toEqual([deleted.seq]);
    again.send({ t: "op", opId: "first", op: first });
    expect((await again.next("ack")).seq).toBe(ack1.seq);
    again.send({ t: "op", opId: "restore-first", op: { kind: "restore", lineId: ack1.line.id, baseVersion: 2 } });
    const restored = await again.next("ack");
    expect(restored.line).toMatchObject({ text: first.text, deleted: false });
    expect(restored.seq).toBeGreaterThan(ack2.seq);
    expect((await api(path, { cookie: owner.cookie })).data.boardState.boards[0]).toMatchObject({
      lineCount: 1,
      savedAt: restored.line.updatedAt,
    });
    reopened.ws.close();
    again.ws.close();
  });

  it("升级既有房间时保留首盘诗句及操作记录", async () => {
    const { owner, roomId } = await setupRoom();
    const client = await connect(roomId, owner.cookie);
    await client.next("welcome");
    const op = { kind: "place", text: "清泉石上流", o: "v", x: 1, y: 2 };
    client.send({ t: "op", opId: "legacy", op });
    const original = await client.next("ack");
    client.ws.close();
    const stub = env.ROOM.getByName(roomId);
    await runInDurableObject(stub, (_room, state) => {
      // 还原只有房间、诗句和操作记录的 v1 SQLite 布局。
      state.storage.sql.exec(`
        DROP INDEX ops_board;
        DROP INDEX lines_board;
        ALTER TABLE lines DROP COLUMN board_id;
        ALTER TABLE ops DROP COLUMN board_id;
        DROP TABLE boards;
        UPDATE meta SET value = '1' WHERE key = 'schema_version';
      `);
    });
    await evictDurableObject(stub, { webSockets: "close" });
    const upgraded = await connect(roomId, owner.cookie);
    const welcome = await upgraded.next("welcome");
    expect(welcome.boardState.activeBoardId).toBe(FIRST_ROOM_BOARD.id);
    expect(welcome.boardState.boards[0]).toEqual({
      ...FIRST_ROOM_BOARD, deduplicateLines: false, lineCount: 1, createdAt: welcome.room.createdAt, savedAt: original.line.updatedAt,
    });
    expect(welcome.lines).toEqual([original.line]);
    upgraded.send({ t: "op", opId: "legacy", op });
    expect(await upgraded.next("ack")).toEqual(original);
    upgraded.ws.close();
  });

  it("房主可重命名和删除棋盘，删除当前盘会同步切换且不会重用历史棋盘", async () => {
    const { owner, roomId, invite } = await setupRoom();
    const member = await newUser();
    await api(`/api/rooms/${roomId}/join`, { cookie: member.cookie, body: { code: invite } });
    const path = `/api/rooms/${roomId}/boards`;
    const firstId = FIRST_ROOM_BOARD.id;
    const a = await connect(roomId, owner.cookie);
    const b = await connect(roomId, member.cookie);
    const oldBoard = (await a.next("welcome")).boardState.boards[0];
    await b.next("welcome");
    const verse = { kind: "place", text: "明月松间照", o: "h", x: 0, y: 0 };
    a.send({ t: "op", opId: "before-delete", op: verse });
    const saved = await a.next("ack");
    await b.next("ops");

    const rename = (name: string, cookie: string) => api(`${path}/${firstId}`, { cookie, method: "PATCH", body: { name } });
    const remove = (id: string, cookie = owner.cookie) => api(`${path}/${id}`, { cookie, method: "DELETE" });
    expect((await rename("试图改名", member.cookie)).status).toBe(403);
    expect((await remove(firstId, member.cookie)).status).toBe(403);
    expect((await rename("  ", owner.cookie)).status).toBe(400);
    expect((await rename(" 松间 ", owner.cookie)).status).toBe(200);
    const renamed = (await b.next("boards")).boardState;
    expect(renamed).toEqual({
      activeBoardId: firstId,
      boards: [{ ...oldBoard, name: "松间", lineCount: 1, savedAt: saved.line.updatedAt }],
    });

    expect((await api(path, { cookie: owner.cookie, body: { name: "备用棋盘" } })).status).toBe(201);
    const second = (await b.next("boards")).boardState.boards[1];
    expect((await api(path, { cookie: owner.cookie, body: { name: "临时棋盘" } })).status).toBe(201);
    const third = (await b.next("boards")).boardState.boards[2];
    expect((await remove(third.id)).status).toBe(200);
    expect((await b.next("boards")).boardState).toEqual({ ...renamed, boards: [...renamed.boards, second] });

    expect((await remove(firstId)).status).toBe(200);
    const next = (await b.next("boards")).boardState;
    expect(next).toEqual({ activeBoardId: second.id, boards: [second] });
    expect((await a.next("boards", (m) => m.boardState.activeBoardId === second.id)).boardState).toEqual(next);
    expect((await remove(firstId)).status).toBe(404);
    a.send({ t: "op", opId: "stale-op", op: verse });
    expect((await a.next("boards", (m) => m.boardState.activeBoardId === second.id)).boardState).toEqual(next);
    const secondClient = await connect(roomId, member.cookie, null, second.id);
    expect((await secondClient.next("welcome")).lines).toEqual([]);
    secondClient.send({ t: "op", opId: "second-board", op: verse });
    const latest = await secondClient.next("ack");

    expect((await remove(second.id)).status).toBe(200);
    const replacement = (await secondClient.next("boards")).boardState;
    expect(replacement.boards).toEqual([{
      id: replacement.activeBoardId, name: FIRST_ROOM_BOARD.name, deduplicateLines: false, lineCount: 0, createdAt: expect.any(Number), savedAt: null,
    }]);
    expect([firstId, second.id, third.id]).not.toContain(replacement.activeBoardId);
    const stub = env.ROOM.getByName(roomId);
    expect(await runInDurableObject(stub, (_room, state) =>
      state.storage.sql.exec(`SELECT (SELECT count(*) FROM lines) AS lines, (SELECT count(*) FROM ops) AS ops`).one(),
    )).toEqual({ lines: 0, ops: 0 });
    await evictDurableObject(stub, { webSockets: "close" });
    const afterRestart = await connect(roomId, owner.cookie, null, replacement.activeBoardId);
    expect(await afterRestart.next("welcome")).toMatchObject({ boardState: replacement, seq: latest.seq, lines: [] });
    afterRestart.send({ t: "op", opId: "after-restart", op: verse });
    expect((await afterRestart.next("ack")).seq).toBeGreaterThan(latest.seq);
    afterRestart.ws.close();
  });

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

  it("RoomDO 写入失败时回滚删除状态和闹钟，可以重新删除", async () => {
    const { owner, roomId } = await setupRoom();
    const path = `/api/rooms/${roomId}`;
    const deleting = { cookie: owner.cookie, method: "DELETE", body: { confirmName: "测试房" } };
    const stub = env.ROOM.getByName(roomId);
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec(`CREATE TRIGGER fail_purge_at BEFORE INSERT ON meta WHEN NEW.key = 'purge_at'
        BEGIN SELECT RAISE(ABORT, 'test room deletion failure'); END`);
    });

    expect((await api(path, deleting)).status).toBe(500);
    expect((await api(path, { cookie: owner.cookie })).status).toBe(200);
    await evictDurableObject(stub);
    await runInDurableObject(stub, async (_, state) => {
      expect(state.storage.sql.exec(`SELECT key FROM meta WHERE key IN ('deleted_at', 'purge_at', 'dirty')`).toArray()).toEqual([]);
      expect(await state.storage.getAlarm()).toBeNull();
      state.storage.sql.exec(`DROP TRIGGER fail_purge_at`);
    });
    expect((await api(path, { cookie: owner.cookie })).status).toBe(200);
    expect((await api("/api/rooms", { cookie: owner.cookie })).data.owned[0].id).toBe(roomId);
    expect((await api(path, deleting)).status).toBe(200);
    expect((await api("/api/rooms", { cookie: owner.cookie })).data.deleted[0].id).toBe(roomId);
  });
});
