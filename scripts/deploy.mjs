// 部署：读取 .env 中的 Cloudflare 凭据 → 主库迁移 → 构建 → 发布
import { execSync } from "node:child_process";
import { cfEnv } from "./cf-env.mjs";

const env = cfEnv();
const run = (cmd) => execSync(cmd, { stdio: "inherit", env });
run("npx tsc -p tsconfig.worker.json");
run("npx tsc -p tsconfig.client.json");
run("npx vitest run");
run("npx wrangler d1 migrations apply jianbing --remote");
run("npx vite build");
run("npx wrangler deploy");
