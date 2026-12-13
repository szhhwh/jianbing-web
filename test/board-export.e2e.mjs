import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
const base = new URL(process.argv[2] ?? "http://127.0.0.1:4187");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname), "Use a local Worker with Turnstile test keys");
const output = await mkdtemp(join(tmpdir(), "jianbing-export-browser."));
const runId = randomUUID().slice(0, 8);
const sessions = ["guest", "owner", "member"].map((role) => `jianbing-export-${runId}-${role}`);
const browser = async (session, ...command) => {
  const { stdout } = await execFile("agent-browser", ["--session", session, ...command], { timeout: 30_000 });
  return stdout.trim();
};
const evaluate = async (session, source) => {
  const execution = execFile("agent-browser", ["--session", session, "--json", "eval", "--stdin"], { timeout: 30_000 });
  execution.child.stdin.end(source);
  const response = JSON.parse((await execution).stdout);
  assert.ok(response.success, JSON.stringify(response));
  return response.data.result;
};
const click = (session, name) => browser(session, "find", "role", "button", "click", "--name", name, "--exact");
const waitFor = (session, condition) => browser(session, "wait", "--fn", condition);
const waitCount = (session, count) => waitFor(
  session,
  `document.querySelector(".room-title .s")?.textContent.replace(/\\s+/g, "").includes("·${count}句")`,
);
// 用真实坐标点元素的上/下边缘：点中心会漏掉边缘的误触区域。
const tapEdge = async (session, selector, edge) => {
  const { data: box } = JSON.parse(await browser(session, "--json", "get", "box", selector));
  const y = edge === "bottom" ? box.y + box.height - 2 : box.y + 2;
  await browser(session, "mouse", "move", String(Math.round(box.x + box.width / 2)), String(Math.round(y)));
  await browser(session, "mouse", "down");
  await browser(session, "mouse", "up");
};
const closeSheet = async (session) => {
  await click(session, "关闭");
  await waitFor(session, "!document.querySelector('.backdrop')");
};
const openExport = async (session) => {
  await click(session, "更多");
  await waitFor(session, 'document.querySelector(".sheet") && !document.querySelector(".sheet").getAnimations().some(animation => animation.playState === "running")');
  await click(session, "导出盘面");
  await waitFor(session, 'document.querySelector(".board-export-settings button:enabled")');
};

async function download(session, name, mime, expectedSize) {
  const target = join(output, name);
  await browser(session, "download", ".board-export-settings button", target);
  const raw = await readFile(target);
  const encoded = {
    "image/png": raw.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "image/jpeg": raw.readUInt16BE(0) === 0xffd8,
    "image/webp": raw.toString("ascii", 0, 4) === "RIFF" && raw.toString("ascii", 8, 12) === "WEBP",
  };
  assert.ok(encoded[mime], `Invalid ${mime} file`);
  const size = await evaluate(session, `(async () => {
    const image = new Image();
    image.src = "data:${mime};base64,${raw.toString("base64")}";
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  })()`);
  assert.deepEqual(size, expectedSize);
  assert.equal(await browser(session, "get", "text", ".board-export-preview-bar span"), `${size[0]} × ${size[1]} px`);
  return raw;
}

async function firstCellPixels(session, image) {
  return evaluate(session, `(async () => {
    const bitmap = new Image();
    bitmap.src = "data:image/png;base64,${image.toString("base64")}";
    await bitmap.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 52;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 84, 153, 52, 52, 0, 0, 52, 52);
    const pixels = ctx.getImageData(0, 0, 52, 52).data;
    if (!pixels.some((value, index) => index % 4 === 0 && value === 43
      && pixels[index + 1] === 38 && pixels[index + 2] === 34)) throw new Error("Expected visible ink");
    return canvas.toDataURL();
  })()`);
}

async function fixtureApi(session, path, body, method = body ? "POST" : "GET", expectedStatus = 200) {
  const result = await evaluate(session, `(async () => {
    const response = await fetch(${JSON.stringify(path)}, {
      method: ${JSON.stringify(method)},
      headers: {"Content-Type":"application/json"},
      body: ${JSON.stringify(body === undefined ? undefined : JSON.stringify(body))},
    });
    const data = await response.json();
    if (response.status !== ${expectedStatus}) throw new Error(\`HTTP \${response.status} \${data.error ?? ""}\`);
    return data;
  })()`);
  return result;
}

async function place(session, room, lines) {
  await evaluate(session, `new Promise((resolve, reject) => {
    const socket = new WebSocket("ws://" + location.host + ${JSON.stringify(`${room}/ws?board=default`)});
    const lines = ${JSON.stringify(lines)};
    const timer = setTimeout(() => { socket.close(); reject(new Error("WebSocket fixture timeout")); }, 8000);
    socket.addEventListener("open", () => socket.send(JSON.stringify({t:"hello", lastSeq:null})));
    socket.addEventListener("message", ({data}) => {
      const message = JSON.parse(data);
      if (message.t === "reject") {
        clearTimeout(timer);
        socket.close();
        reject(new Error(message.message));
      }
      if (message.t !== "welcome" && message.t !== "ack") return;
      const line = lines.shift();
      if (line) socket.send(JSON.stringify({t:"op", opId:crypto.randomUUID(), op:{kind:"place", ...line}}));
      else {
        clearTimeout(timer);
        socket.close();
        resolve(true);
      }
    });
  })`);
}

async function guestExport(session) {
  await browser(session, "open", new URL("/guest", base).href);
  await browser(session, "set", "device", "iPhone 14");
  await click(session, "新建诗盘");
  await browser(session, "fill", "#board-name", "离线诗会");
  await click(session, "创建");
  await waitCount(session, 0);
  assert.equal(await browser(session, "get", "count", '.topbar [aria-label="全览"]'), "1");
  await click(session, "更多");
  assert.equal(await evaluate(session, `Array.from(document.querySelectorAll(".sheet button"))
    .find(button => button.textContent.trim() === "导出盘面")?.disabled`), true);
  await closeSheet(session);
  await click(session, "写一句诗");
  await browser(session, "fill", ".composer input", "春江潮水连海平");
  await click(session, "生成活字");
  await click(session, "落子");
  await waitCount(session, 1);
  await click(session, "写一句诗");
  await browser(session, "fill", ".composer input", "白日依山尽");
  await click(session, "生成活字");
  await openExport(session);
  assert.equal(await browser(session, "get", "value", "#board-export-title"), "离线诗会");
  assert.equal(await evaluate(session, `document.documentElement.scrollWidth <= innerWidth
    && !document.querySelector(".board-export-settings textarea")
    && !document.querySelector(".board-export-settings").textContent.match(/署名|寄语/)`), true);
  const pending = await download(session, "guest-pending.png", "image/png", [532, 316]);
  await closeSheet(session);
  await click(session, "取消");
  await openExport(session);
  assert.deepEqual(await download(session, "guest-confirmed.png", "image/png", [532, 316]), pending);
  await waitFor(session, "navigator.serviceWorker.controller");
  await browser(session, "set", "offline", "on");
  await browser(session, "reload");
  await waitCount(session, 1);
  await openExport(session);
  assert.equal(await browser(session, "is", "checked", ".board-export-checks label:first-child input"), "true");
  await browser(session, "fill", "#board-export-title", "导出的图");
  await browser(session, "uncheck", ".board-export-checks label:nth-child(1) input");
  await browser(session, "uncheck", ".board-export-checks label:nth-child(2) input");
  await browser(session, "check", ".board-export-checks label:nth-child(3) input");
  await browser(session, "select", "#board-export-resolution", "1.5");
  await browser(session, "select", "#board-export-format", "image/jpeg");
  await download(session, "guest-offline.jpg", "image/jpeg", [798, 474]);
  await browser(session, "select", "#board-export-format", "image/webp");
  await download(session, "guest-offline.webp", "image/webp", [798, 474]);
  await closeSheet(session);
  await openExport(session);
  assert.equal(await browser(session, "get", "value", "#board-export-title"), "离线诗会");
}

async function onlineExport(owner, member) {
  for (const [index, session] of [owner, member].entries()) {
    await browser(session, "open", new URL("/guest", base).href);
    await browser(session, "set", "viewport", "390", "844");
    await fixtureApi(session, "/api/auth/register", {
      username: `exp${index}_${runId}`, password: randomUUID(), turnstileToken: "XXXX.DUMMY.TOKEN.XXXX",
    });
  }
  const { room: created } = await fixtureApi(owner, "/api/rooms", { name: "联机测试房间" });
  const room = `/api/rooms/${created.id}`;
  const { room: info } = await fixtureApi(owner, room);
  await fixtureApi(owner, `${room}/boards/default`, { name: "江月小集" }, "PATCH");
  await browser(owner, "open", new URL(`/r/${created.id}`, base).href);
  await browser(member, "open", new URL(`/r/${created.id}?c=${info.inviteCode}`, base).href);
  await waitFor(member, '[...document.querySelectorAll("button")].some(button => button.textContent.trim() === "加入房间")');
  await click(member, "加入房间");
  await waitCount(owner, 0);
  await waitCount(member, 0);
  for (const width of [320, 375, 430]) {
    await browser(member, "set", "viewport", String(width), "740");
    assert.equal(await evaluate(member, `document.querySelector(".topbar").offsetHeight`), 56, `Top bar at ${width}px`);
    assert.equal(await evaluate(member, `(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const room = bounds(".room-title .t");
      const board = bounds(".board-switch");
      const stats = bounds(".room-stats");
      return room.right <= board.left && room.top < board.bottom && board.top < room.bottom
        && board.bottom <= stats.top && board.right <= bounds(".spin-ccw").left
        && document.querySelector(".room-stats").scrollWidth <= document.querySelector(".room-stats").clientWidth;
    })()`), true, `Room and board should share a row above the stats at ${width}px`);
  }
  assert.equal(await browser(member, "get", "count", '.zoom-ctrl [aria-label="全览"]'), "1");
  await click(member, "写一句诗");
  assert.equal(await browser(member, "is", "visible", ".zoom-ctrl"), "false");
  await click(member, "收起");
  await waitFor(member, 'document.querySelector(".zoom-ctrl")?.offsetHeight > 0');
  await browser(member, "set", "viewport", "390", "844");
  await fixtureApi(owner, room, { locked: true }, "PATCH");
  await waitFor(member, 'document.querySelector(".room-stats")?.textContent.includes("已锁定")');
  assert.equal(await browser(member, "get", "count", ".spin-ccw,.spin-cw"), "0");
  assert.equal(await browser(owner, "get", "count", ".spin-ccw,.spin-cw"), "2");
  await fixtureApi(owner, room, { locked: false }, "PATCH");
  await waitFor(member, 'document.querySelector(".spin-ccw")');
  await place(owner, room, [
    { text: "春江潮水连海平", o: "h", x: -17, y: -2 },
    { text: "海上明月共潮生", o: "v", x: -12, y: -2 },
    { text: "月是故乡明", o: "hr", x: 17, y: 3 },
    { text: "明月几时有", o: "vr", x: 13, y: 3 },
  ]);
  await waitCount(owner, 4);
  await waitCount(member, 4);
  await click(owner, "放大");
  await click(owner, "放大");
  await openExport(owner);
  await openExport(member);
  assert.equal(await browser(member, "get", "value", "#board-export-title"), "江月小集");
  const initial = await download(owner, "owner.png", "image/png", [1988, 628]);
  assert.deepEqual(await download(member, "member.png", "image/png", [1988, 628]), initial);
  await place(member, room, [{ text: "大漠孤烟直", o: "h", x: 70, y: 21 }]);
  assert.deepEqual(await download(owner, "frozen.png", "image/png", [1988, 628]), initial);
  await closeSheet(owner);
  await waitCount(owner, 5);
  await click(owner, "全览");
  await openExport(owner);
  const latest = await download(owner, "latest.png", "image/png", [4952, 1512]);
  assert.equal(await firstCellPixels(owner, latest), await firstCellPixels(owner, initial));
  await closeSheet(member);
  await waitCount(member, 5);
  await openExport(member);
  assert.deepEqual(await download(member, "latest-member.png", "image/png", [4952, 1512]), latest);
  await browser(owner, "select", "#board-export-resolution", "2");
  await download(owner, "latest-ultra.png", "image/png", [9904, 3024]);
  await closeSheet(owner);
  await place(member, room, [{ text: "黄河入海流", o: "h", x: 315, y: 21 }]);
  await waitCount(owner, 6);
  await openExport(owner);
  await browser(owner, "select", "#board-export-format", "image/webp");
  await waitFor(owner, `document.querySelector(".board-export-settings button").disabled
    && document.querySelector(".board-export-settings [role=alert]")?.textContent.includes("WebP")`);
  await browser(owner, "select", "#board-export-format", "image/png");
  await waitFor(owner, 'document.querySelector(".board-export-settings button:enabled")');
  await browser(owner, "select", "#board-export-resolution", "2");
  await waitFor(owner, `document.querySelector(".board-export-settings button").disabled
    && document.querySelector(".board-export-settings [role=alert]")?.textContent.includes("图片尺寸过大")`);
  await browser(owner, "select", "#board-export-resolution", "1");
  await waitFor(owner, 'document.querySelector(".board-export-settings button:enabled")');
  await closeSheet(owner);
  await fixtureApi(owner, `${room}/boards`, { name: "秋思" }, "POST", 201);
  await fixtureApi(owner, `${room}/boards`, { name: "新盘", size: { width: 7, height: 3 } }, "POST", 201);
  const next = (await fixtureApi(owner, room)).boardState.boards.find(board => board.name === "新盘");
  await fixtureApi(owner, `${room}/boards/${next.id}/activate`, undefined, "POST");
  await waitCount(owner, 0);
  await waitCount(member, 0);
  for (const [selector, edge] of [[".room-title .t", "bottom"], [".room-stats", "top"], [".room-stats", "bottom"]]) {
    await tapEdge(member, selector, edge);
    assert.equal(await browser(member, "get", "count", ".backdrop"), "0", `Tapping ${selector} ${edge} edge opened the boards sheet`);
  }
  await browser(member, "click", ".board-switch");
  await click(member, "查看江月小集");
  await waitFor(member, 'document.querySelector(".preview-bar")');
  assert.match(await browser(member, "get", "text", ".room-stats"), /仅查看/);
  assert.equal(await browser(member, "get", "text", ".room-title .bump"), "6");
  assert.equal(await evaluate(member, `document.querySelectorAll(".composer input,button.composer-pill,.pending-bar,.spin-ccw,.spin-cw").length`), 0);
  assert.equal((await fixtureApi(member, room)).boardState.activeBoardId, next.id);
  await openExport(member);
  assert.equal(await browser(member, "get", "value", "#board-export-title"), "江月小集");
  await closeSheet(member);
  await browser(member, "click", ".board-switch");
  await waitFor(member, 'document.querySelector(".sheet .room-card")');
  assert.equal(await browser(member, "get", "text", ".board-name"), "江月小集");
  await closeSheet(member);
  assert.equal(await browser(member, "get", "text", ".board-name"), "江月小集");
  assert.equal(await browser(member, "get", "count", ".preview-bar"), "1");
  await browser(member, "click", ".board-switch");
  await click(member, "查看秋思");
  await waitFor(member, 'document.querySelector(".board-name")?.textContent === "秋思" && !document.querySelector(".sheet")');
  assert.equal(await browser(member, "get", "count", ".preview-bar"), "1");
  assert.equal((await fixtureApi(member, room)).boardState.activeBoardId, next.id);
  assert.equal(await browser(owner, "get", "text", ".board-name"), "新盘");
  await browser(member, "click", ".board-switch");
  await waitFor(member, 'document.querySelector(".sheet .room-card")');
  await browser(member, "back");
  await waitFor(member, '!document.querySelector(".sheet")');
  assert.equal(await browser(member, "get", "text", ".board-name"), "秋思");
  await browser(member, "click", ".board-switch");
  await browser(member, "click", '.sheet button[aria-label="返回当前诗盘"]');
  await waitFor(member, 'document.querySelector("button.composer-pill") && !document.querySelector(".sheet")');
  assert.equal(await browser(member, "get", "text", ".board-name"), "新盘");
  await browser(member, "click", ".board-switch");
  await click(member, "查看江月小集");
  await waitFor(member, 'document.querySelector(".preview-bar")');
  await click(member, "返回当前诗盘");
  await waitCount(member, 0);
  await waitFor(member, 'document.querySelector("button.composer-pill")');
  const backFromPreview = async () => {
    await browser(member, "click", ".board-switch");
    await click(member, "查看秋思");
    await waitFor(member, 'document.querySelector(".preview-bar")');
    await click(member, "返回");
    await waitFor(member, '!document.querySelector(".preview-bar")');
    assert.equal(await browser(member, "get", "url"), new URL("/", base).href);
    await waitFor(member, 'document.querySelector(".home-page .tabs") && !document.querySelector(".sheet")');
  };
  await backFromPreview();
  await browser(member, "find", "role", "button", "click", "--name", "我加入的");
  await browser(member, "click", ".room-list .room-card");
  await waitFor(member, 'document.querySelector("button.composer-pill")');
  await backFromPreview();
  assert.match(await browser(member, "get", "text", '.tabs [aria-selected="true"]'), /我加入的/);
  assert.doesNotMatch(await browser(owner, "errors"), /\S/);
  assert.doesNotMatch(await browser(member, "errors"), /\S/);
}

try {
  await guestExport(sessions[0]);
  console.log("PASS guest export, pending exclusion, offline reload, PNG/JPEG/WebP");
  await onlineExport(sessions[1], sessions[2]);
  console.log("PASS member sync, offscreen layout, fixed-size glyphs, frozen export, WebP size limit");
  console.log(`Downloaded images: ${output}`);
} finally {
  await Promise.allSettled(sessions.map((session) => browser(session, "close")));
}
