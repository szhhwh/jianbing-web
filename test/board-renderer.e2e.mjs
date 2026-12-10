import assert from "node:assert/strict";
import { execFile as spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { promisify } from "node:util";

const execFile = promisify(spawn);
const base = new URL(process.argv[2] ?? "http://127.0.0.1:4187");
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(base.hostname), "Use a local test server");

async function withPoemBoard(check, device) {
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
  const waitForPoem = () => browser("wait", "--fn", `document.querySelector(".room-title .s")?.textContent.includes("1 句")`);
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
    await browser("fill", "#board-name", "字形缓存回归");
    await click("创建");
    await click("写一句诗");
    await browser("fill", ".composer input", "春江潮水连海平");
    await click("生成活字");
    await click("落子");
    await waitForPoem();
    await browser("reload");
    await waitForPoem();
    await browser("wait", ".board-canvas");
    await check({ browser, click, evaluate, boardPixels });
    assert.doesNotMatch(await browser("errors"), /\S/);
  } finally {
    await browser("close");
  }
}

async function checkGlyphs(label, invalidate) {
  await withPoemBoard(async ({ evaluate, boardPixels }) => {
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
  }, "iPhone 14");
});
