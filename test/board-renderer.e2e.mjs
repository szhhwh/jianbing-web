import assert from "node:assert/strict";
import { execFile as spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { promisify } from "node:util";

const execFile = promisify(spawn);
const base = new URL(process.argv[2] ?? "http://127.0.0.1:4187");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname), "Use a local test server");

async function withPoemBoard(check, { device, fixture, size } = {}) {
  const session = `jianbing-renderer-${randomUUID().slice(0, 8)}`;
  const browser = async (...args) => {
    const { stdout } = await execFile("agent-browser", ["--session", session, ...args], { timeout: 30_000 });
    return stdout.trim();
  };
  const evaluate = async (fn, arg) => {
    const command = execFile("agent-browser", ["--session", session, "--json", "eval", "--stdin"], {
      timeout: 30_000,
    });
    command.child.stdin.end(`(${fn})(${JSON.stringify(arg) ?? ""})`);
    const response = JSON.parse((await command).stdout);
    assert.ok(response.success, JSON.stringify(response));
    return response.data.result;
  };
  const click = (name) => browser("find", "role", "button", "click", "--name", name, "--exact");
  const waitForPoem = (count = 1) => browser("wait", "--fn",
    `document.querySelector(".room-title .s")?.textContent.includes("${count} 句")`);
  const boardPixels = async () => {
    await evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    const path = (await browser("screenshot")).match(/(\/.+\.png)\s*$/m)?.[1];
    assert.ok(path, "Expected a PNG screenshot path");
    const png = (await readFile(path)).toString("base64");
    return evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = Math.round(image.height / 2);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, -Math.round(image.height / 4));
      // Sample the middle of the viewport, away from the controls.
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const counts = { ink: 0, squares: 0, bands: 0 };
      const near = (r, g, b, red, green, blue) =>
        Math.abs(r - red) <= 1 && Math.abs(g - green) <= 1 && Math.abs(b - blue) <= 1;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (r < 100 && g < 100 && b < 100) counts.ink++;
        // Overview ink and the author's band color composited over paper.
        if (near(r, g, b, 134, 128, 120)) counts.squares++;
        if (near(r, g, b, 237, 219, 206)) counts.bands++;
      }
      return counts;
    }, png);
  };

  try {
    await browser("open", new URL("/guest", base).href);
    if (device) await browser("set", "device", device);
    else await browser("set", "viewport", "390", "844");
    await click("新建诗盘");
    await browser("fill", "#board-name", "盘面渲染回归");
    if (size) {
      await browser("find", "role", "tab", "click", "--name", "固定大小", "--exact");
      await browser("fill", "#board-width", String(size.width));
      await browser("fill", "#board-height", String(size.height));
    }
    await click("创建");
    await waitForPoem(0);
    let count = 1;
    if (fixture) {
      await browser("wait", "--fn", `localStorage.getItem("jb:cam:local:guest:" + location.pathname.split("/").at(-1)) !== null`);
      count = await evaluate(fixture);
    } else {
      await click("写一句诗");
      await browser("fill", ".composer input", "春江潮水连海平");
      await click("生成活字");
      await click("落子");
      await waitForPoem();
    }
    await browser("reload");
    await waitForPoem(count);
    await browser("wait", ".board-canvas");
    await check({ browser, click, evaluate, boardPixels });
    assert.doesNotMatch(await browser("errors"), /\S/);
  } finally {
    await browser("close");
  }
}

test("统计沿用页面、诗句和操作条动效，定位返回保留查询，减少动态效果时取消延迟", async () => {
  await withPoemBoard(async ({ browser, click, evaluate }) => {
    const openStats = async () => {
      await click("更多");
      await browser("wait", "--fn", 'document.querySelector(".sheet")?.getAnimations().length === 0');
      await click("诗盘统计");
      await browser("wait", ".stats-page");
    };
    await evaluate(() => {
      window.motionLog = [];
      document.addEventListener("animationstart", event => {
        if (event.target.closest(".stats-page, .stats-location")) window.motionLog.push(event.animationName);
      });
    });
    await openStats();
    await browser("wait", "--fn", 'document.querySelector(".stats-content").getAnimations().length === 0');
    assert.ok(await evaluate(() => window.motionLog.includes("page-in")));
    await browser("click", ".stats-letters button:first-child");
    await browser("wait", "--fn", 'getComputedStyle(document.querySelector(".stats-overview")).visibility === "hidden"');
    const query = await browser("get", "value", ".stats-search input");
    assert.ok(query);
    await browser("click", ".stats-line");
    await browser("wait", ".stats-locator");
    await browser("wait", "--fn", 'document.querySelector(".stats-locator").getAnimations().length === 0');
    assert.ok(await evaluate(() => window.motionLog.includes("bar-pop")));
    assert.equal(await browser("get", "count", ".stats-next"), "0");
    await browser("back");
    await browser("wait", "--fn", '!document.querySelector(".stats-location")');
    assert.equal(await browser("get", "value", ".stats-search input"), query);
    await evaluate(() => {
      const page = document.querySelector(".stats-page");
      page.addEventListener("animationstart", event => {
        if (event.animationName === "fade-out") history.forward();
      }, { once: true });
      page.querySelector("header button").click();
    });
    await browser("wait", ".stats-locator");
    await browser("back");
    await browser("wait", "--fn", '!document.querySelector(".stats-location")');
    assert.ok(await evaluate(() => !document.querySelector(".stats-page").inert));
    await browser("click", ".stats-content header button");
    await browser("wait", "--fn", '!document.querySelector(".stats-page")');
    assert.ok(await evaluate(() => window.motionLog.includes("fade-out")));
    await browser("set", "media", "reduced-motion");
    await openStats();
    assert.ok(await evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches &&
      [...document.querySelectorAll(".stats-page, .stats-page *")].every(element => {
        const style = getComputedStyle(element);
        return [style.animationDelay, style.transitionDelay, style.animationDuration, style.transitionDuration]
          .every(value => value.split(",").every(time => parseFloat(time) < 0.001));
      })));
  });
});

test("统计切换重复句时平移镜头，返回统计恢复原视角，直接回盘保留定位", async () => {
  await withPoemBoard(async ({ browser, click, evaluate }) => {
    await click("更多");
    await browser("wait", "--fn", 'document.querySelector(".sheet")?.getAnimations().length === 0');
    await click("诗盘统计");
    await browser("wait", ".stats-page");
    await browser("click", ".stats-content [role=tab]:last-child");
    await browser("wait", "--fn", 'getComputedStyle(document.querySelector(".stats-overview")).visibility === "hidden"');
    await click("重复");
    await browser("click", ".stats-line");
    await browser("wait", "--fn", 'document.querySelector(".stats-locator")?.getAnimations().length === 0');
    const positions = await evaluate(async () => {
      const canvas = document.querySelector(".board-canvas");
      const probe = document.createElement("canvas");
      probe.width = canvas.width;
      probe.height = 1;
      const context = probe.getContext("2d", { willReadFrequently: true });
      const samples = new Set();
      document.querySelector(".stats-locator .stats-next").click();
      const start = performance.now();
      while (performance.now() - start < 600) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        context.clearRect(0, 0, probe.width, 1);
        context.drawImage(canvas, 0, -10);
        const pixels = context.getImageData(0, 0, probe.width, 1).data;
        const grid = pixels.findIndex((value, index) => index % 4 === 0 && value < pixels[0] - 5);
        if (grid >= 0) samples.add(grid / 4);
      }
      return [...samples];
    });
    assert.match(await browser("get", "text", ".stats-locator"), /第 2/);
    const exposed = await evaluate(async () => {
      const page = document.querySelector(".stats-page");
      const toolbar = document.querySelector(".topbar");
      const frames = [];
      document.querySelector(".stats-locator .stats-return-stats").click();
      const start = performance.now();
      while (performance.now() - start < 600) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const opacity = Number(getComputedStyle(page).opacity);
        if (opacity < 1 && getComputedStyle(toolbar).visibility === "visible") frames.push(opacity);
      }
      return frames;
    });
    assert.ok(positions.length > 2, `切换位置时只观察到这些网格坐标 ${positions}`);
    assert.deepEqual(exposed, [], `返回时工具栏露出，统计页透明度为 ${exposed}`);
    assert.ok(await evaluate(() => getComputedStyle(document.querySelector(".topbar")).visibility === "visible"));
    assert.doesNotMatch(await evaluate(() => document.querySelector(".stats-page").textContent), /点按定位|点诗句回到盘面/);
    assert.equal(await evaluate(() => document.querySelector(".stats-scene button, .stats-scene svg")), null);
    assert.equal(await browser("get", "text", '.stats-filters [aria-pressed="true"]'), "重复");
    const cameraKey = await evaluate(() => `jb:cam:local:guest:${location.pathname.split("/").at(-1)}`);
    const camera = () => evaluate(key => JSON.parse(localStorage.getItem(key)), cameraKey);
    assert.deepEqual(await camera(), { x: 16 * 44, y: 8.5 * 44, z: 1 });

    await browser("click", ".stats-line");
    await browser("wait", "--fn", 'document.querySelector(".stats-locator")?.getAnimations().length === 0');
    const offset = await evaluate(async () => {
      const space = document.querySelector(".stats-space").getBoundingClientRect();
      document.querySelector(".stats-next").click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      document.querySelector(".stats-locator .primary").click();
      return innerHeight / 2 - space.top - space.height / 2;
    });
    await browser("wait", "--fn", '!document.querySelector(".stats-page, .stats-location, .room[inert], .board-surface[data-locating]")');
    assert.deepEqual(await evaluate(() => history.state.jianbing.panels), []);
    await browser("wait", "--fn", `JSON.parse(localStorage.getItem("${cameraKey}")).x === 3 * 44`);
    // denseBoard 第二处“江月”占 (2, 0) 和 (3, 0)，快速回盘也应停在这两格之间。
    assert.deepEqual(await camera(), { x: 3 * 44, y: 0.5 * 44 + offset, z: 1 });
  }, { fixture: denseBoard });
});

test("固定盘重载后保留尺寸，整行落子成功，旋转越界无法落子", async () => {
  await withPoemBoard(async ({ browser, click, evaluate }) => {
    assert.match(await browser("get", "text", ".room-title .s"), /7 × 3 格/);
    const tapLine = () => evaluate(() => {
      const surface = document.querySelector(".board-surface");
      const bounds = surface.getBoundingClientRect();
      surface.setPointerCapture = () => {};
      for (const type of ["pointerdown", "pointerup"]) {
        surface.dispatchEvent(new PointerEvent(type, {
          pointerId: 1, pointerType: "touch", clientX: bounds.width / 2, clientY: bounds.height / 2,
        }));
      }
    });
    await tapLine();
    await browser("wait", ".sel-bar");
    await click("改竖排");
    await browser("wait", ".pending-bar .bad");
    await click("超出盘面范围");
    await browser("wait", ".pending-bar .bad");
    await click("取消");
    await tapLine();
    await browser("wait", ".sel-bar");
    assert.equal(await browser("get", "text", ".sel-head b"), "春江潮水连海平");
  }, { size: { width: 7, height: 3 } });
});

async function checkGlyphs(label, invalidate) {
  await withPoemBoard(async ({ browser, evaluate, boardPixels }) => {
    // 等首次全览完成并保存视角，避免在缩放途中采样字形。
    await browser("wait", "--fn", `localStorage.getItem("jb:cam:local:guest:" + location.pathname.split("/").at(-1)) !== null`);
    const before = (await boardPixels()).ink;
    assert.ok(before > 100, `Expected the confirmed line to be visible, got ${before} ink pixels`);
    await evaluate(invalidate);
    const after = (await boardPixels()).ink;
    assert.ok(after >= before * 0.98, `${label} erased confirmed glyphs (${before} → ${after} dark pixels)`);
  });
}

test("confirmed glyphs remain visible after a font loading event", async () => {
  await checkGlyphs("Font loading", () => {
    document.fonts.dispatchEvent(new Event("loadingdone"));
  });
});

test("confirmed glyphs remain visible after restoring a WebGL context", async () => {
  await checkGlyphs("WebGL restore", () => {
    const canvas = document.querySelector(".board-canvas");
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    const extension = gl?.getExtension("WEBGL_lose_context");
    if (!extension) throw new Error("This test needs WebGL and WEBGL_lose_context");
    return new Promise((resolve) => {
      canvas.addEventListener("webglcontextlost", () => setTimeout(() => extension.restoreContext(), 200), { once: true });
      canvas.addEventListener("webglcontextrestored", resolve, { once: true });
      extension.loseContext();
    }).then(() => true);
  });
});

test("overview keeps the WebGL canvas and draws squares at reduced resolution", async () => {
  await withPoemBoard(async ({ browser, click, evaluate, boardPixels }) => {
    const canvasInfo = () => evaluate(() => {
      const canvases = document.querySelectorAll(".board-canvas");
      const canvas = canvases[0];
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      window.boardProbe ??= { canvas, gl };
      return [
        canvases.length,
        !!gl && canvas === window.boardProbe.canvas && gl === window.boardProbe.gl,
        canvas.width,
        canvas.height,
      ];
    });
    const savedCamera = `JSON.parse(localStorage.getItem("jb:cam:local:guest:" + location.pathname.split("/").at(-1)))`;
    const detail = [1, true, 1170, 2532];
    const overview = [1, true, 585, 1266];

    assert.deepEqual(await canvasInfo(), detail);
    assert.ok((await boardPixels()).ink > 100);
    for (let i = 0; i < 6; i++) await click("缩小");
    await browser("wait", "--fn", `${savedCamera}?.z === 0.2`);
    const pixels = await boardPixels();
    assert.ok(pixels.bands < 30, `Ordinary lines left visible bands, sampled ${JSON.stringify(pixels)}`);
    assert.ok(pixels.squares > 100, `Expected overview squares, sampled ${JSON.stringify(pixels)}`);
    assert.deepEqual(await canvasInfo(), overview);

    await evaluate(() => document.querySelector(".board-surface").dispatchEvent(new WheelEvent("wheel", {
      deltaX: 24,
      cancelable: true,
    })));
    await boardPixels();
    assert.deepEqual(await canvasInfo(), overview);

    // Keep the same backing surface through the threshold, then commit detail
    // resolution after zoom input has stopped.
    const movingWidths = await evaluate(async () => {
      const surface = document.querySelector(".board-surface");
      const canvas = document.querySelector(".board-canvas");
      const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const widths = [];
      let z = 0.2;
      for (const target of [0.36, 0.285, 0.36, 0.285, 0.36]) {
        surface.dispatchEvent(new WheelEvent("wheel", {
          clientX: 195, clientY: 422, ctrlKey: true, cancelable: true, deltaY: Math.log(z / target) / 0.0025,
        }));
        z = target;
        await nextFrame();
        widths.push(canvas.width);
      }
      return widths;
    });
    assert.deepEqual(movingWidths, [585, 585, 585, 585, 585]);
    await browser("wait", "--fn", `document.querySelector(".board-canvas").width === ${detail[2]}`);
    assert.ok((await boardPixels()).ink > 100);

    for (let i = 0; i < 4; i++) await click("放大");
    await browser("wait", "--fn", `${savedCamera}?.z > 0.64`);
    assert.ok((await boardPixels()).ink > 100);
    assert.deepEqual(await canvasInfo(), detail);
  }, { device: "iPhone 14" });
});

test("selecting and clearing a line keep other bands visible on the first frame", async () => {
  await withPoemBoard(async ({ evaluate }) => {
    const result = await evaluate(async () => {
      const surface = document.querySelector(".board-surface");
      const canvas = document.querySelector(".board-canvas");
      const { width, height } = surface.getBoundingClientRect();
      const screen = (x, y) => [width / 2 + (x - 16) * 44, height / 2 + (y - 8.5) * 44];
      const probe = document.createElement("canvas");
      probe.width = 3;
      probe.height = 1;
      const ctx = probe.getContext("2d", { willReadFrequently: true });
      const hasBand = ([r, g, b, a]) =>
        a === 255 && Math.abs(r - 237) <= 1 && Math.abs(g - 219) <= 1 && Math.abs(b - 206) <= 1;
      function sample() {
        // Read in the same rAF as the board render, before WebGL presents its buffer.
        return new Promise((resolve) => requestAnimationFrame(() => {
          [[13.2, 12.2], [18.2, 12.2], [14.2, 8.2]].forEach(([x, y], i) => {
            const [sx, sy] = screen(x, y);
            ctx.clearRect(i, 0, 1, 1);
            const px = Math.round(sx * canvas.width / width);
            const py = Math.round(sy * canvas.height / height);
            ctx.drawImage(canvas, px, py, 1, 1, i, 0, 1, 1);
          });
          resolve(Array.from({ length: 3 }, (_, i) => [...ctx.getImageData(i, 0, 1, 1).data]));
        }));
      }
      function tap(x, y) {
        const [clientX, clientY] = screen(x, y);
        // Synthetic pointers never register with the browser's pointer capture API.
        surface.setPointerCapture = () => {};
        for (const type of ["pointerdown", "pointerup"]) {
          surface.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: "touch", clientX, clientY }));
        }
        return sample();
      }
      let before;
      for (let i = 0; i < 60; i++) {
        surface.dispatchEvent(new WheelEvent("wheel", { cancelable: true }));
        before = await sample();
        if (before.every(hasBand)) break;
      }
      const selected = await tap(14.5, 8.5);
      const menu = document.querySelector(".sel-bar");
      const menuText = menu?.querySelector(".sel-head b")?.textContent;
      const menuVisible = menu && getComputedStyle(menu).visibility === "visible";
      const cleared = await tap(14.5, 7.5);
      return { before, ready: before.every(hasBand), selected, cleared, menuText, menuVisible, menuClosed: !document.querySelector(".sel-bar") };
    });
    assert.ok(result.ready, `Expected all three sampled bands to be ready, got ${JSON.stringify(result.before)}`);
    assert.equal(result.menuText, "春江潮水");
    assert.ok(result.menuVisible);
    assert.notDeepEqual(result.selected[2], result.before[2], "Expected the tapped band to highlight");
    assert.deepEqual(result.selected.slice(0, 2), result.before.slice(0, 2), "Opening the menu changed unrelated bands");
    assert.ok(result.menuClosed);
    assert.deepEqual(result.cleared, result.before, "Closing the menu changed the board");
  }, { device: "iPhone 14", fixture: denseBoard });
});

test("a sustained touch leaves the board idle until the finger moves", async () => {
  await withPoemBoard(async ({ browser, evaluate }) => {
    const result = await evaluate(async () => {
      const surface = document.querySelector(".board-surface");
      const { width, height } = surface.getBoundingClientRect();
      surface.setPointerCapture = () => {};
      async function press(row, duration = 0, dx = 0) {
        const pointer = {
          pointerId: 1, pointerType: "touch", clientX: width / 2 - 66, clientY: height / 2 + row * 44,
        };
        surface.dispatchEvent(new PointerEvent("pointerdown", pointer));
        if (duration) await new Promise((resolve) => setTimeout(resolve, duration));
        if (dx) {
          pointer.clientX += dx;
          surface.dispatchEvent(new PointerEvent("pointermove", pointer));
        }
        surface.dispatchEvent(new PointerEvent("pointerup", pointer));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await press(0, 650);
      const actionsAfterHold = !!document.querySelector(".sel-bar");
      await press(0);
      const actionsAfterTap = !!document.querySelector(".sel-bar");
      await press(-1);
      await press(-1, 650);
      const composerAfterHold = !!document.querySelector(".composer input");
      await press(0, 650, 44);
      const pendingAfterDrag = !!document.querySelector(".pending-bar");
      return { actionsAfterHold, actionsAfterTap, composerAfterHold, pendingAfterDrag };
    });
    assert.deepEqual(result, {
      actionsAfterHold: false, actionsAfterTap: true, composerAfterHold: false, pendingAfterDrag: false,
    });
    const savedCamera = `JSON.parse(localStorage.getItem("jb:cam:local:guest:" + location.pathname.split("/").at(-1)))`;
    await browser("wait", "--fn", `${savedCamera}?.x < 16 * 44`);
  }, { device: "iPhone 14", fixture: denseBoard });
});

async function denseBoard() {
  const boardId = location.pathname.split("/").at(-1);
  const lines = [];
  const add = (x, y, text) => lines.push({
    id: `line-${x}-${y}`, x, y, text, o: "h", authorId: "local:guest",
    version: 1, createdAt: 1, updatedAt: 1, deleted: false,
  });
  // One selected band crosses two tiles whose combined geometry exceeds a frame's preparation budget.
  add(14, 8, "春江潮水");
  for (let y = 0; y < 16; y++) {
    if (y === 7 || y === 8) continue;
    for (let x = 0; x < 32; x += 2) add(x, y, "江月");
  }
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("jianbing-guest");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(["boards", "board_catalog"], "readwrite");
      tx.objectStore("boards").put({ lines, seq: lines.length, lastOpId: null }, boardId);
      const catalog = tx.objectStore("board_catalog");
      const entry = catalog.get(boardId);
      entry.onsuccess = () => catalog.put({ ...entry.result, lineCount: lines.length });
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
  localStorage.setItem(`jb:cam:local:guest:${boardId}`, JSON.stringify({ x: 16 * 44, y: 8.5 * 44, z: 1 }));
  return lines.length;
}
