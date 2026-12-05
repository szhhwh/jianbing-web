// 把 data/poems.json 导入 D1 诗词库（jianbing-poems）。
// 先比对库中记录的版本号，一致则跳过；不一致时整体清空重建（诗词库是只读参考数据，重建是安全的）。
// 用法：node scripts/seed-poems.mjs --local | --remote [--force]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cfEnv } from "./cf-env.mjs";

const DB = "jianbing-poems";
const remote = process.argv.includes("--remote");
const force = process.argv.includes("--force");
if (!remote && !process.argv.includes("--local")) {
  console.error("请指定 --local 或 --remote");
  process.exit(1);
}
const where = remote ? "--remote" : "--local";
const env = cfEnv({ required: remote });

const data = JSON.parse(readFileSync("data/poems.json", "utf8"));

function wrangler(args, opts = {}) {
  return execFileSync("npx", ["wrangler", "d1", "execute", DB, where, ...args], { env, encoding: "utf8", ...opts });
}

function currentVersion() {
  try {
    const out = wrangler(["--json", "--command", "SELECT value FROM poem_meta WHERE key = 'version'"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(out)[0]?.results?.[0]?.value ?? null;
  } catch {
    return null;
  }
}

const have = currentVersion();
if (have === data.version && !force) {
  console.log(`诗词库已是最新版本 ${have}，跳过导入`);
  process.exit(0);
}
console.log(`导入诗词库：${have ?? "（空）"} → ${data.version}`);

/** 与 worker/poems.ts 中的 tokens() 保持一致：每个汉字 → "x" + 码位十六进制 */
const token = (ch) => "x" + ch.codePointAt(0).toString(16);
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;

const sql = [
  "DELETE FROM poem_lines;",
  "DELETE FROM poems;",
  "INSERT INTO poem_fts (poem_fts) VALUES ('delete-all');",
  "DELETE FROM poem_meta;",
];
const poems = [];
const lines = [];
const fts = [];
let lineId = 0;
data.poems.forEach(([title, author, dynasty, source, ls], i) => {
  const poemId = i + 1;
  poems.push(`(${poemId},${q(title)},${q(author)},${q(dynasty)},${q(source)})`);
  ls.forEach((text, seq) => {
    lineId++;
    lines.push(`(${lineId},${poemId},${seq},${q(text)})`);
    fts.push(`(${lineId},${q(Array.from(text, token).join(" "))})`);
  });
});
const chunk = (rows, head) => {
  for (let i = 0; i < rows.length; i += 400) sql.push(`${head} VALUES ${rows.slice(i, i + 400).join(",")};`);
};
chunk(poems, "INSERT INTO poems (id, title, author, dynasty, source)");
chunk(lines, "INSERT INTO poem_lines (id, poem_id, seq, text)");
chunk(fts, "INSERT INTO poem_fts (rowid, chars)");
sql.push(`INSERT INTO poem_meta (key, value) VALUES ('version', ${q(data.version)}), ('lines', '${lineId}');`);

mkdirSync(".wrangler/tmp", { recursive: true });
const file = ".wrangler/tmp/poems-seed.sql";
writeFileSync(file, sql.join("\n") + "\n");
wrangler(["--yes", "--file", file], { stdio: "inherit" });
console.log(`完成：${poems.length} 首，${lineId} 句`);
