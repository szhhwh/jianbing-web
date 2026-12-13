import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { LIMITS, type Me, type RoomSettings, type RoomSummary } from "../shared/protocol";
import { isBoardSize, MAX_BOARD_SIDE } from "../shared/rules";
import { getUsernameIssue, normalizeUsername } from "../shared/username";
import { t } from "../shared/i18n";
import {
  hashPassword,
  newRecoveryCode,
  normalizeRecoveryCode,
  randomId,
  randomToken,
  sha256Hex,
  timingSafeEqualHex,
} from "./util";
import { hanChars, SUGGEST_REV, suggestPoems } from "./poems";
import { d1Limit, nextD1Day, usernameConflict } from "./d1";
import { readUsernames } from "./usernames";

export { RoomDO } from "./room-do";

type AppEnv = { Bindings: Env; Variables: { user: Me } };
type Ctx = Context<AppEnv>;

const SESSION_COOKIE = "jb_session";
const SESSION_TTL = 30 * 24 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;

const app = new Hono<AppEnv>();

// ---------------- 通用 ----------------

app.onError((err, c) => {
  console.error(err);
  const limit = d1Limit(err);
  if (limit) {
    if (limit === "daily") {
      const now = Date.now();
      c.header("Retry-After", String(Math.ceil((nextD1Day(now) - now) / 1000)));
      return c.json({ error: t("worker.d1DailyLimit"), code: "D1_DAILY_LIMIT" }, 503);
    }
    return c.json({ error: t("worker.d1StorageLimit"), code: "D1_STORAGE_LIMIT" }, 503);
  }
  return c.json({ error: t("worker.internalError") }, 500);
});

/** 防跨站：所有非 GET 请求与 WebSocket 都要求同源 Origin。 */
app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  const isWs = c.req.header("Upgrade") === "websocket";
  if (c.req.method !== "GET" || isWs) {
    const origin = c.req.header("Origin");
    if (origin && origin !== new URL(c.req.url).origin) return c.json({ error: t("worker.invalidOrigin") }, 403);
  }
  await next();
});

async function readJson<T = Record<string, unknown>>(c: Ctx): Promise<Partial<T>> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function clientIp(c: Ctx) {
  return c.req.header("CF-Connecting-IP") ?? "local";
}

/** 固定窗口限流，返回是否允许。 */
async function rateLimit(c: Ctx, key: string, limit: number, windowMs: number): Promise<boolean> {
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN ?2 - window_start > ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN ?2 - window_start > ?3 THEN ?2 ELSE window_start END
     RETURNING count`,
  )
    .bind(key, now, windowMs)
    .first<{ count: number }>();
  return (row?.count ?? 0) <= limit;
}

// ---------------- 会话 ----------------

async function newSession(c: Ctx, userId: string) {
  const token = randomToken();
  const now = Date.now();
  const insert = c.env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`)
    .bind(await sha256Hex(token), userId, now, now + SESSION_TTL);
  return { token, insert };
}

function setSessionCookie(c: Ctx, token: string) {
  const secure = new URL(c.req.url).protocol === "https:";
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL / 1000,
  });
}

async function currentUser(c: Ctx): Promise<Me | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token || token.length > 128) return null;
  const hash = await sha256Hex(token);
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `SELECT s.expires_at, u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(hash, now)
    .first<{ expires_at: number; id: string; username: string }>();
  if (!row) return null;
  // 滑动续期：剩余不足 15 天时延长
  if (row.expires_at - now < SESSION_TTL / 2) {
    try {
      await c.env.DB.prepare(`UPDATE sessions SET expires_at = ? WHERE token_hash = ?`)
        .bind(now + SESSION_TTL, hash)
        .run();
      setSessionCookie(c, token);
    } catch (error) {
      if (!d1Limit(error)) throw error;
      console.warn("session renewal deferred", error);
    }
  }
  return { id: row.id, username: row.username };
}

const requireUser = async (c: Ctx, next: () => Promise<void>) => {
  const user = await currentUser(c);
  if (!user) return c.json({ error: t("worker.loginRequired") }, 401);
  c.set("user", user);
  await next();
};

// ---------------- 账号 ----------------

function validatePassword(pw: string): string | null {
  if (pw.length < 8) return t("worker.passwordTooShort");
  if (pw.length > 128) return t("worker.passwordTooLong");
  return null;
}

const turnstileUnavailable = (c: Ctx) => c.json({ error: t("worker.turnstileUnavailable") }, 503);

app.get("/api/auth/turnstile", (c) => {
  const { TURNSTILE_SITE_KEY: siteKey, TURNSTILE_SECRET_KEY: secret } = c.env;
  if (!siteKey || !secret) return turnstileUnavailable(c);
  return c.json({ siteKey });
});

async function verifyTurnstile(c: Ctx, token: string) {
  if (!token || token.length > 2048) return c.json({ error: t("worker.turnstileRequired") }, 400);
  const { TURNSTILE_SITE_KEY: siteKey, TURNSTILE_SECRET_KEY: secret } = c.env;
  if (!siteKey || !secret) return turnstileUnavailable(c);

  const body = new URLSearchParams({ secret, response: token });
  const ip = c.req.header("CF-Connecting-IP");
  if (ip) body.set("remoteip", ip);
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return turnstileUnavailable(c);
    const result = await response.json<{ success: boolean; "error-codes"?: string[] }>();
    if (result.success === true) return;
    const errors = result["error-codes"] ?? [];
    if (errors.some((code) => ["internal-error", "missing-input-secret", "invalid-input-secret"].includes(code))) {
      return turnstileUnavailable(c);
    }
    return c.json({ error: t("worker.turnstileFailed") }, 403);
  } catch {
    return turnstileUnavailable(c);
  }
}

app.post("/api/auth/register", async (c) => {
  const body = await readJson(c);
  const username = normalizeUsername(str(body.username));
  const password = str(body.password);
  if (getUsernameIssue(username)) return c.json({ error: t("worker.invalidUsername") }, 400);
  const pwErr = validatePassword(password);
  if (pwErr) return c.json({ error: pwErr }, 400);
  if (!(await rateLimit(c, `reg:${clientIp(c)}`, 10, 3600_000)))
    return c.json({ error: t("worker.registerRateLimited") }, 429);
  const challengeError = await verifyTurnstile(c, str(body.turnstileToken));
  if (challengeError) return challengeError;

  const key = username.toLowerCase();
  const exists = await c.env.DB.prepare(`SELECT 1 FROM users WHERE username_key = ?`).bind(key).first();
  if (exists) return c.json({ error: t("worker.usernameTaken") }, 409);

  const { hash, salt } = await hashPassword(password);
  const recoveryCode = newRecoveryCode();
  const id = randomId(12);
  const session = await newSession(c, id);
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO users (id, username, username_key, pw_hash, pw_salt, recovery_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, username, key, hash, salt, await sha256Hex(normalizeRecoveryCode(recoveryCode)), Date.now()),
      session.insert,
    ]);
  } catch (error) {
    if (usernameConflict(error)) return c.json({ error: t("worker.usernameTaken") }, 409);
    throw error;
  }
  setSessionCookie(c, session.token);
  return c.json({ user: { id, username }, recoveryCode });
});

app.post("/api/auth/login", async (c) => {
  const body = await readJson(c);
  const password = str(body.password);
  const key = normalizeUsername(str(body.username)).toLowerCase();
  if (!(await rateLimit(c, `login:${clientIp(c)}:${key}`, 10, 600_000)))
    return c.json({ error: t("worker.tooManyAttemptsWait") }, 429);
  const challengeError = await verifyTurnstile(c, str(body.turnstileToken));
  if (challengeError) return challengeError;
  const user = await c.env.DB.prepare(`SELECT id, username, pw_hash, pw_salt FROM users WHERE username_key = ?`)
    .bind(key)
    .first<{ id: string; username: string; pw_hash: string; pw_salt: string }>();
  if (!user) {
    await hashPassword(password); // 统一耗时，避免枚举用户名
    return c.json({ error: t("worker.invalidCredentials") }, 401);
  }
  const { hash } = await hashPassword(password, user.pw_salt);
  if (!timingSafeEqualHex(hash, user.pw_hash)) return c.json({ error: t("worker.invalidCredentials") }, 401);
  const session = await newSession(c, user.id);
  await session.insert.run();
  setSessionCookie(c, session.token);
  return c.json({ user: { id: user.id, username: user.username } });
});

app.post("/api/auth/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(await sha256Hex(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

app.post("/api/auth/recover", async (c) => {
  const body = await readJson(c);
  const key = normalizeUsername(str(body.username)).toLowerCase();
  const code = normalizeRecoveryCode(str(body.recoveryCode));
  const password = str(body.newPassword);
  const pwErr = validatePassword(password);
  if (pwErr) return c.json({ error: pwErr }, 400);
  if (!(await rateLimit(c, `recover:${clientIp(c)}`, 10, 3600_000)))
    return c.json({ error: t("worker.tooManyAttempts") }, 429);
  const user = await c.env.DB.prepare(`SELECT id, username, recovery_hash FROM users WHERE username_key = ?`)
    .bind(key)
    .first<{ id: string; username: string; recovery_hash: string }>();
  if (!user || !timingSafeEqualHex(await sha256Hex(code), user.recovery_hash))
    return c.json({ error: t("worker.invalidRecovery") }, 401);
  const { hash, salt } = await hashPassword(password);
  const recoveryCode = newRecoveryCode();
  const session = await newSession(c, user.id);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET pw_hash = ?, pw_salt = ?, recovery_hash = ? WHERE id = ?`).bind(
      hash,
      salt,
      await sha256Hex(normalizeRecoveryCode(recoveryCode)),
      user.id,
    ),
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(user.id),
    session.insert,
  ]);
  setSessionCookie(c, session.token);
  return c.json({ user: { id: user.id, username: user.username }, recoveryCode });
});

app.get("/api/me", async (c) => {
  const user = await currentUser(c);
  return c.json({ user });
});

app.post("/api/me/username", requireUser, async (c) => {
  const { id } = c.get("user");
  const body = await readJson(c);
  const username = normalizeUsername(str(body.username));
  if (getUsernameIssue(username)) return c.json({ error: t("worker.invalidUsername") }, 400);

  try {
    await c.env.DB.prepare(`UPDATE users SET username = ?, username_key = ? WHERE id = ?`)
      .bind(username, username.toLowerCase(), id)
      .run();
  } catch (error) {
    if (usernameConflict(error)) return c.json({ error: t("worker.usernameTaken") }, 409);
    throw error;
  }

  c.executionCtx.waitUntil(refreshRoomMemberNames(c.env, id).catch((error) => {
    console.warn("room member name refresh deferred", id, error);
  }));
  return c.json({ user: { id, username } });
});

app.post("/api/me/password", requireUser, async (c) => {
  const body = await readJson(c);
  const me = c.get("user");
  const oldPw = str(body.oldPassword);
  const newPw = str(body.newPassword);
  const pwErr = validatePassword(newPw);
  if (pwErr) return c.json({ error: pwErr }, 400);
  if (!(await rateLimit(c, `pw:${me.id}`, 10, 600_000))) return c.json({ error: t("worker.rateLimited") }, 429);
  const row = await c.env.DB.prepare(`SELECT pw_hash, pw_salt FROM users WHERE id = ?`)
    .bind(me.id)
    .first<{ pw_hash: string; pw_salt: string }>();
  const { hash: oldHash } = await hashPassword(oldPw, row!.pw_salt);
  if (!timingSafeEqualHex(oldHash, row!.pw_hash)) return c.json({ error: t("worker.oldPasswordIncorrect") }, 401);
  const { hash, salt } = await hashPassword(newPw);
  const session = await newSession(c, me.id);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?`).bind(hash, salt, me.id),
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(me.id),
    session.insert,
  ]);
  setSessionCookie(c, session.token);
  return c.json({ ok: true });
});

app.post("/api/me/recovery-code", requireUser, async (c) => {
  const me = c.get("user");
  const body = await readJson(c);
  const row = await c.env.DB.prepare(`SELECT pw_hash, pw_salt FROM users WHERE id = ?`)
    .bind(me.id)
    .first<{ pw_hash: string; pw_salt: string }>();
  const { hash } = await hashPassword(str(body.password), row!.pw_salt);
  if (!timingSafeEqualHex(hash, row!.pw_hash)) return c.json({ error: t("worker.passwordIncorrect") }, 401);
  const recoveryCode = newRecoveryCode();
  await c.env.DB.prepare(`UPDATE users SET recovery_hash = ? WHERE id = ?`)
    .bind(await sha256Hex(normalizeRecoveryCode(recoveryCode)), me.id)
    .run();
  return c.json({ recoveryCode });
});

// ---------------- 房间 ----------------

const ROOM_ID_RE = /^[a-z0-9]{6,16}$/;

function roomStub(env: Env, roomId: string) {
  return env.ROOM.get(env.ROOM.idFromName(roomId));
}

async function refreshRoomMemberNames(env: Env, userId: string) {
  const rooms = await env.DB.prepare(
    `SELECT id FROM rooms WHERE owner_id = ?
     UNION SELECT room_id AS id FROM room_members WHERE user_id = ?`,
  ).bind(userId, userId).all<{ id: string }>();
  await Promise.all(rooms.results.map(async ({ id }) => {
    try {
      await roomStub(env, id).refreshOnlineMemberName(userId);
    } catch (error) {
      console.warn("room member name refresh deferred", id, userId, error);
    }
  }));
}

function indexNotice(indexPending?: boolean) {
  return indexPending ? { warning: t("worker.roomIndexSyncPending") } : {};
}

type RoomCandidate = {
  id: string;
  owner_name: string;
  line_count: number;
  last_active_at: number;
};

function readRoomListStates(env: Env, userId: string, candidates: { id: string }[]) {
  return Promise.all(candidates.map(({ id }) => roomStub(env, id).listState(userId)));
}

function validName(name: string, max: number): string | null {
  const n = name.normalize("NFC").trim();
  if (!n) return null;
  if (Array.from(n).length > max) return null;
  return n;
}

app.get("/api/rooms", requireUser, async (c) => {
  const me = c.get("user");
  const [owned, joined] = await c.env.DB.batch<RoomCandidate>([
    c.env.DB.prepare(
      `SELECT r.id, u.username AS owner_name, r.line_count, r.last_active_at
       FROM rooms r JOIN users u ON u.id = r.owner_id
       WHERE r.owner_id = ? ORDER BY r.last_active_at DESC`,
    ).bind(me.id),
    c.env.DB.prepare(
      `SELECT r.id, u.username AS owner_name, r.line_count, r.last_active_at
       FROM room_members m JOIN rooms r ON r.id = m.room_id JOIN users u ON u.id = r.owner_id
       WHERE m.user_id = ? AND r.owner_id != ? ORDER BY m.last_visit_at DESC`,
    ).bind(me.id, me.id),
  ]);
  const candidates = [...owned.results, ...joined.results];
  const lists: Record<"owned" | "joined" | "deleted", RoomSummary[]> = { owned: [], joined: [], deleted: [] };
  try {
    const states = await readRoomListStates(c.env, me.id, candidates);
    for (const [index, state] of states.entries()) {
      if (!state) continue;
      const { owner_name, line_count, last_active_at } = candidates[index];
      const group = state.deletedAt !== null ? "deleted" : state.role === "owner" ? "owned" : "joined";
      lists[group].push({ ...state, ownerName: owner_name, lineCount: line_count, lastActiveAt: last_active_at });
    }
  } catch (error) {
    console.error("room list state unavailable", error);
    return c.json({ error: t("worker.roomListRefreshFailed") }, 503);
  }
  lists.deleted.sort((a, b) => b.deletedAt! - a.deletedAt!);
  return c.json(lists);
});

app.post("/api/rooms", requireUser, async (c) => {
  const me = c.get("user");
  const body = await readJson(c);
  const name = validName(str(body.name), LIMITS.roomNameMax);
  if (!name) return c.json({ error: t("worker.roomNameLength", { max: LIMITS.roomNameMax }) }, 400);
  const size = body.size;
  if (size !== undefined && !isBoardSize(size)) return c.json({ error: t("boards.invalidSize", { max: MAX_BOARD_SIDE }) }, 400);
  const { deduplicateLines } = body;
  if (deduplicateLines !== undefined && typeof deduplicateLines !== "boolean") return c.json({ error: t("worker.invalidParams") }, 400);
  const candidates = await c.env.DB.prepare(`SELECT id FROM rooms WHERE owner_id = ?`)
    .bind(me.id)
    .all<{ id: string }>();
  if (candidates.results.length >= LIMITS.maxOwnedRooms) {
    const owned = await readRoomListStates(c.env, me.id, candidates.results);
    if (owned.filter((room) => room?.deletedAt === null).length >= LIMITS.maxOwnedRooms) {
      return c.json({ error: t("worker.ownedRoomsLimit") }, 409);
    }
  }

  const now = Date.now();
  const room: RoomSettings = {
    id: randomId(10),
    name,
    ownerId: me.id,
    locked: false,
    allowEditOthers: false,
    inviteCode: randomId(8),
    createdAt: now,
  };
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO rooms (id, owner_id, name, created_at, last_active_at, line_count, member_count)
       VALUES (?, ?, ?, ?, ?, 0, 1)`,
    ).bind(room.id, me.id, name, now, now),
    c.env.DB.prepare(
      `INSERT INTO room_members (room_id, user_id, role, joined_at, last_visit_at) VALUES (?, ?, 'owner', ?, ?)`,
    ).bind(room.id, me.id, now, now),
  ]);
  try {
    await roomStub(c.env, room.id).init(room, { userId: me.id, username: me.username }, size, deduplicateLines);
  } catch (error) {
    try {
      await c.env.DB.prepare(`DELETE FROM rooms WHERE id = ?`).bind(room.id).run();
    } catch (cleanupError) {
      console.error("room creation cleanup failed", room.id, cleanupError);
    }
    throw error;
  }
  return c.json({ room: { id: room.id, name } });
});

/** 未加入时查看邀请信息 */
app.get("/api/rooms/:id/preview", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const r = await roomStub(c.env, id).preview(c.req.query("c") ?? "");
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  let ownerName = r.owner.username;
  try {
    const [owner] = await readUsernames(c.env.DB, [r.owner.userId]);
    ownerName = owner?.username ?? ownerName;
  } catch (error) {
    console.warn("invite owner name lookup skipped", id, error);
  }
  return c.json({ name: r.name, memberCount: r.memberCount, ownerName });
});

app.post("/api/rooms/:id/join", requireUser, async (c) => {
  const me = c.get("user");
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const body = await readJson(c);
  const r = await roomStub(c.env, id).join(me.id, me.username, str(body.code));
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ ok: true, role: r.role, ...indexNotice(r.indexPending) });
});

app.get("/api/rooms/:id", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const r = await roomStub(c.env, id).info(c.get("user").id);
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ room: r.room, role: r.role, members: r.members, boardState: r.boardState });
});

app.post("/api/rooms/:id/boards", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const body = await readJson(c);
  const name = validName(str(body.name), LIMITS.boardNameMax);
  if (!name) return c.json({ error: t("worker.boardNameLength", { max: LIMITS.boardNameMax }) }, 400);
  const size = body.size;
  if (size !== undefined && !isBoardSize(size)) return c.json({ error: t("boards.invalidSize", { max: MAX_BOARD_SIDE }) }, 400);
  const { deduplicateLines } = body;
  if (deduplicateLines !== undefined && typeof deduplicateLines !== "boolean") return c.json({ error: t("worker.invalidParams") }, 400);
  const r = await roomStub(c.env, id).createBoard(c.get("user").id, name, size, deduplicateLines);
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ ok: true }, 201);
});

app.get("/api/rooms/:id/boards/:boardId", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const result = await roomStub(c.env, id).viewBoard(c.get("user").id, c.req.param("boardId") ?? "");
  if (!result.ok) return c.json({ error: result.error }, result.status as 403);
  return c.json({ lines: result.lines });
});

app.patch("/api/rooms/:id/boards/:boardId", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const body = await readJson(c);
  if ("size" in body) return c.json({ error: t("boards.sizeImmutable") }, 400);
  const { deduplicateLines } = body;
  if (deduplicateLines !== undefined && typeof deduplicateLines !== "boolean") return c.json({ error: t("worker.invalidParams") }, 400);
  const name = body.name === undefined ? undefined : validName(str(body.name), LIMITS.boardNameMax);
  if (name === null || (name === undefined && deduplicateLines === undefined)) {
    return c.json({ error: t("worker.boardNameLength", { max: LIMITS.boardNameMax }) }, 400);
  }
  const r = await roomStub(c.env, id).updateBoard(c.get("user").id, c.req.param("boardId") ?? "", name, deduplicateLines);
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ ok: true });
});

app.delete("/api/rooms/:id/boards/:boardId", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const r = await roomStub(c.env, id).deleteBoard(c.get("user").id, c.req.param("boardId") ?? "");
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ ok: true });
});

app.post("/api/rooms/:id/boards/:boardId/activate", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const r = await roomStub(c.env, id).activateBoard(c.get("user").id, c.req.param("boardId") ?? "");
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ ok: true });
});

app.patch("/api/rooms/:id", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const body = await readJson(c);
  const patch: { name?: string; locked?: boolean; allowEditOthers?: boolean } = {};
  if (body.name !== undefined) {
    const name = validName(str(body.name), LIMITS.roomNameMax);
    if (!name) return c.json({ error: t("worker.roomNameLength", { max: LIMITS.roomNameMax }) }, 400);
    patch.name = name;
  }
  if (typeof body.locked === "boolean") patch.locked = body.locked;
  if (typeof body.allowEditOthers === "boolean") patch.allowEditOthers = body.allowEditOthers;
  const r = await roomStub(c.env, id).updateSettings(c.get("user").id, patch);
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ room: r.room, ...indexNotice(r.indexPending) });
});

app.post("/api/rooms/:id/invite/reset", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const r = await roomStub(c.env, id).resetInvite(c.get("user").id);
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ room: r.room });
});

async function removeMember(c: Ctx, roomId: string, targetId: string) {
  const r = await roomStub(c.env, roomId).removeMember(c.get("user").id, targetId);
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ ok: true, ...indexNotice(r.indexPending) });
}

app.post("/api/rooms/:id/kick", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const body = await readJson(c);
  const target = str(body.userId);
  if (!target || target === c.get("user").id) return c.json({ error: t("worker.invalidParams") }, 400);
  return removeMember(c, id, target);
});

app.post("/api/rooms/:id/leave", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  return removeMember(c, id, c.get("user").id);
});

app.delete("/api/rooms/:id", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const body = await readJson(c);
  const r = await roomStub(c.env, id).softDelete(c.get("user").id, str(body.confirmName).trim());
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ ok: true, purgeAt: r.purgeAt });
});

app.post("/api/rooms/:id/restore", requireUser, async (c) => {
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const r = await roomStub(c.env, id).restoreRoom(c.get("user").id);
  if (!r.ok) return c.json({ error: r.error }, r.status as 403);
  return c.json({ ok: true });
});

// ---------------- 诗句提示 ----------------

/** 结果按查询串缓存在边缘（诗词库只读，重新导入后最多一天内生效） */
app.get("/api/poems/suggest", requireUser, async (c) => {
  const q = hanChars(c.req.query("q") ?? "");
  const must = hanChars(c.req.query("c") ?? "")[0] ?? null;
  if (q.length === 0 && !must) return c.json({ items: [] });

  const url = new URL(c.req.url);
  const key = new Request(`${url.origin}/__cache/poems/suggest?v=${SUGGEST_REV}&q=${encodeURIComponent(q.join(""))}&c=${must ?? ""}`);
  const cache = (caches as unknown as { default: Cache }).default;
  const hit = await cache.match(key);
  if (hit) {
    const res = new Response(hit.body, hit);
    res.headers.set("Cache-Control", "private, max-age=600");
    return res;
  }
  const items = await suggestPoems(c.env.POEMS, q, must);
  const body = JSON.stringify({ items });
  c.executionCtx.waitUntil(
    cache.put(key, new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" } })),
  );
  return new Response(body, { headers: { "Content-Type": "application/json", "Cache-Control": "private, max-age=600" } });
});

app.get("/api/rooms/:id/ws", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.json({ error: t("worker.websocketRequired") }, 426);
  const id = c.req.param("id") ?? "";
  if (!ROOM_ID_RE.test(id)) return c.json({ error: t("worker.roomNotFound") }, 404);
  const user = await currentUser(c);
  if (!user) return c.json({ error: t("worker.loginRequired") }, 401);
  const req = new Request(c.req.raw);
  req.headers.set("X-JB-User-Id", user.id);
  return roomStub(c.env, id).fetch(req);
});

app.all("/api/*", (c) => c.json({ error: t("worker.apiNotFound") }, 404));

// ---------------- 定时清理 ----------------

async function scheduled(_controller: ScheduledController, env: Env) {
  const now = Date.now();
  const due = await env.DB.prepare(`SELECT id FROM rooms WHERE purge_at IS NOT NULL AND purge_at <= ?`)
    .bind(now)
    .all<{ id: string }>();
  for (const { id } of due.results) {
    try {
      if (await roomStub(env, id).purgeIfDue()) {
        await env.DB.prepare(`DELETE FROM rooms WHERE id = ? AND purge_at <= ?`).bind(id, now).run();
      }
    } catch (e) {
      console.error("purge failed", id, e);
    }
  }
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).bind(now),
    env.DB.prepare(`DELETE FROM rate_limits WHERE window_start <= ?`).bind(now - DAY),
  ]);
}

export default {
  fetch: app.fetch,
  scheduled,
} satisfies ExportedHandler<Env>;
