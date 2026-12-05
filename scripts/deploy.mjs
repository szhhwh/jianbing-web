// 部署：读取 .env 中的 Cloudflare 凭据 → 远程 D1 迁移 → 构建 → 发布
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const env = { ...process.env };
if (existsSync(".env")) {
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] ??= m[2].replace(/^['"]|['"]$/g, "");
  }
}
env.CLOUDFLARE_API_TOKEN ??= env.CF_SECRET_ID;
env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) {
  console.error("缺少 Cloudflare 凭据：请在 .env 中设置 CF_SECRET_ID 与 CF_ACCOUNT_ID");
  process.exit(1);
}

const run = (cmd) => execSync(cmd, { stdio: "inherit", env });
run("npx tsc -p tsconfig.worker.json");
run("npx tsc -p tsconfig.client.json");
run("npx vitest run");
run("npx wrangler d1 migrations apply jianbing --remote");
run("npx vite build");
run("npx wrangler deploy");
