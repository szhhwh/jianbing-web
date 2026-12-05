// 读取 .env 中的 Cloudflare 凭据，返回供 wrangler 使用的环境变量
import { existsSync, readFileSync } from "node:fs";

export function cfEnv({ required = true } = {}) {
  const env = { ...process.env };
  if (existsSync(".env")) {
    for (const line of readFileSync(".env", "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] ??= m[2].replace(/^['"]|['"]$/g, "");
    }
  }
  env.CLOUDFLARE_API_TOKEN ??= env.CF_SECRET_ID;
  env.CLOUDFLARE_ACCOUNT_ID ??= env.CF_ACCOUNT_ID;
  if (required && (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID)) {
    console.error("缺少 Cloudflare 凭据：请在 .env 中设置 CF_SECRET_ID 与 CF_ACCOUNT_ID");
    process.exit(1);
  }
  return env;
}
