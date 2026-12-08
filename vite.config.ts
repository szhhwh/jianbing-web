import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import preact from "@preact/preset-vite";

function offlineWorker(): Plugin {
  return {
    name: "jianbing-offline-worker",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "client",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const publicAssets = [
          "/favicon.svg",
          "/manifest.webmanifest",
          "/icons/apple-touch-icon.png",
          "/icons/icon-192.png",
          "/icons/icon-512.png",
          "/poems-license.txt",
        ];
        const assets = [...publicAssets, ...Object.keys(bundle)
          .filter((name) => name.startsWith("assets/") && !name.endsWith(".map"))
          .sort()
          .map((name) => `/${name}`)];
        const worker = readFileSync(new URL("./client/sw.js", import.meta.url), "utf8");
        const hash = createHash("sha256").update(worker).update(JSON.stringify(assets));
        for (const asset of publicAssets) hash.update(readFileSync(new URL(`./public${asset}`, import.meta.url)));
        const html = bundle["index.html"];
        if (html?.type !== "asset") this.error("离线缓存需要构建后的 index.html");
        const shell = html.source.toString();
        const buildId = hash.update(shell).digest("hex").slice(0, 16);
        const cacheName = `jianbing-offline-${buildId}`;
        const appShell = shell.replace("</head>", `  <meta name="app-build" content="${buildId}" />\n  </head>`);
        html.source = appShell;
        this.emitFile({
          type: "asset",
          fileName: "sw.js",
          source: `const CACHE_NAME = ${JSON.stringify(cacheName)};\nconst ASSETS = new Set(${JSON.stringify(assets)});\nconst APP_SHELL = ${JSON.stringify(appShell)};\n${worker}`,
        });
      },
    },
  };
}

export default defineConfig({
  plugins: [preact(), cloudflare(), offlineWorker()],
});
