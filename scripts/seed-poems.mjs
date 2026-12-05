// 将 data/poems.json 的差量同步到 D1 诗词库（jianbing-poems）。
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cfEnv } from "./cf-env.mjs";

const DB = "jianbing-poems";
const PAGE_SIZE = 3000;
const ROWS_PER_STATEMENT = 200;
const [where, ...extraArgs] = process.argv.slice(2);
if ((where !== "--local" && where !== "--remote") || extraArgs.length) {
  console.error("用法：node scripts/seed-poems.mjs --local | --remote");
  process.exit(1);
}
const env = cfEnv({ required: where === "--remote" });

function wrangler(args, opts = {}) {
  return execFileSync("npx", ["wrangler", "d1", ...args], { env, encoding: "utf8", ...opts });
}

function query(sql) {
  const response = wrangler(["execute", DB, where, "--json", "--command", sql]);
  const [result] = JSON.parse(response);
  if (!result?.success) throw new Error("读取诗词库失败");
  return result.results;
}

function readRows(table) {
  const rows = [];
  for (let after = 0; ; ) {
    const page = query(`SELECT * FROM ${table} WHERE id > ${after} ORDER BY id LIMIT ${PAGE_SIZE}`);
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
    after = page.at(-1).id;
  }
}

function poemKey({ title, author, dynasty, source }) {
  return JSON.stringify([title, author, dynasty, source]);
}

// 相同题名和作者可以对应多首诗。优先复用元数据相同且共享诗句最多的记录。
function matchPoems(incoming, existing, linesByText) {
  const byId = new Map(existing.map((poem) => [poem.id, poem]));
  const byKey = new Map();
  for (const poem of existing) {
    const key = poemKey(poem);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(poem.id);
  }
  const matches = [];
  for (const [index, poem] of incoming.entries()) {
    const overlap = new Map();
    for (const text of poem.lines) {
      const id = linesByText.get(text)?.poem_id;
      if (id !== undefined) overlap.set(id, (overlap.get(id) ?? 0) + 1);
    }
    const key = poemKey(poem);
    for (const [id, shared] of overlap) {
      matches.push({ index, id, shared, samePoem: Number(key === poemKey(byId.get(id))) });
    }
  }
  matches.sort((a, b) => b.samePoem - a.samePoem || b.shared - a.shared || a.index - b.index || a.id - b.id);
  const assigned = new Map();
  const used = new Set();
  for (const { index, id } of matches) {
    if (assigned.has(index) || used.has(id)) continue;
    assigned.set(index, id);
    used.add(id);
  }

  let nextId = (existing.at(-1)?.id ?? 0) + 1;
  return incoming.map((poem, index) => {
    const id = assigned.get(index) ?? byKey.get(poemKey(poem))?.find((id) => !used.has(id)) ?? nextId++;
    used.add(id);
    return { ...poem, id };
  });
}

const literal = (value) => value === null ? "NULL" : typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`;
// 与 worker/poems.ts 一致。删除旧 FTS 记录时需要原文对应的完整词元。
const tokens = (text) => Array.from(text, (ch) => "x" + ch.codePointAt(0).toString(16)).join(" ");

function addInserts(sql, head, rows, onConflict = "") {
  for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
    const values = rows.slice(i, i + ROWS_PER_STATEMENT).map((row) => `(${row.map(literal).join(",")})`);
    sql.push(`${head} VALUES ${values.join(",\n")}${onConflict};`);
  }
}

function addDeletes(sql, table, ids) {
  for (let i = 0; i < ids.length; i += ROWS_PER_STATEMENT) {
    sql.push(`DELETE FROM ${table} WHERE id IN (${ids.slice(i, i + ROWS_PER_STATEMENT).join(",")});`);
  }
}

function main() {
  const { version, poems } = JSON.parse(readFileSync("data/poems.json", "utf8"));
  if (!version || !poems.length) throw new Error("词库缺少版本或诗词");
  const incoming = poems.map(([title, author, dynasty, source, lines]) => ({ title, author, dynasty, source, lines }));
  const texts = new Set();
  for (const poem of incoming) {
    if (!poem.lines.length) throw new Error(`作品缺少诗句：${poem.title}`);
    for (const text of poem.lines) {
      if (!text || texts.has(text)) throw new Error(`词库包含空诗句或重复诗句：${text}`);
      texts.add(text);
    }
  }

  wrangler(["migrations", "apply", DB, where], { stdio: "inherit" });
  const meta = new Map(query("SELECT key, value FROM poem_meta WHERE key IN ('version', 'import_revision')").map(
    ({ key, value }) => [key, value],
  ));
  const previous = meta.get("version") ?? null;
  if (previous === version) {
    console.log(`诗词库已是最新版本 ${version}`);
    return;
  }

  const oldPoems = readRows("poems");
  const oldLines = readRows("poem_lines");
  const oldPoemsById = new Map(oldPoems.map((poem) => [poem.id, poem]));
  const oldLinesByText = new Map(oldLines.map((line) => [line.text, line]));
  const matched = matchPoems(incoming, oldPoems, oldLinesByText);
  const poemIds = new Set(matched.map((poem) => poem.id));
  const removedPoems = oldPoems.filter((poem) => !poemIds.has(poem.id));
  const changedPoems = matched.filter((poem) => {
    const old = oldPoemsById.get(poem.id);
    return !old || poemKey(old) !== poemKey(poem);
  });
  const removedLines = oldLines.filter((line) => !texts.has(line.text));
  const addedLines = [];
  const changedLines = [];
  let nextLineId = (oldLines.at(-1)?.id ?? 0) + 1;
  for (const poem of matched) {
    for (const [seq, text] of poem.lines.entries()) {
      const old = oldLinesByText.get(text);
      if (!old) addedLines.push([nextLineId++, poem.id, seq, text]);
      else if (old.poem_id !== poem.id || old.seq !== seq) changedLines.push([old.id, poem.id, seq, text]);
    }
  }

  // 导入期间如果另一条命令已提交，NOT NULL 约束会中止这次导入。
  const revision = literal(meta.get("import_revision") ?? null);
  const sql = [`INSERT INTO poem_meta (key, value) VALUES ('import_revision', CASE
    WHEN (SELECT value FROM poem_meta WHERE key = 'import_revision') IS ${revision}
      AND (SELECT value FROM poem_meta WHERE key = 'version') IS ${literal(previous)}
    THEN ${literal(randomUUID())} END)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value;`];
  addInserts(sql, "INSERT INTO poems (id, title, author, dynasty, source)",
    changedPoems.map(({ id, title, author, dynasty, source }) => [id, title, author, dynasty, source]),
    " ON CONFLICT(id) DO UPDATE SET title = excluded.title, author = excluded.author, dynasty = excluded.dynasty, source = excluded.source");
  addInserts(sql, "INSERT INTO poem_fts (poem_fts, rowid, chars)", removedLines.map(({ id, text }) => ["delete", id, tokens(text)]));
  addDeletes(sql, "poem_lines", removedLines.map(({ id }) => id));
  addInserts(sql, "INSERT INTO poem_lines (id, poem_id, seq, text)", [...addedLines, ...changedLines],
    " ON CONFLICT(id) DO UPDATE SET poem_id = excluded.poem_id, seq = excluded.seq");
  addInserts(sql, "INSERT INTO poem_fts (rowid, chars)", addedLines.map(([id, , , text]) => [id, tokens(text)]));
  addDeletes(sql, "poems", removedPoems.map(({ id }) => id));
  addInserts(sql, "INSERT INTO poem_meta (key, value)", [["version", version], ["lines", String(texts.size)]],
    " ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE value IS NOT excluded.value");

  console.log(`诗词库 ${previous ?? "（空）"} → ${version}`);
  console.log(`作品新增或更新 ${changedPoems.length} 首，删除 ${removedPoems.length} 首`);
  console.log(`诗句新增 ${addedLines.length} 句，更新归属或篇内顺序 ${changedLines.length} 句，删除 ${removedLines.length} 句`);
  const dir = mkdtempSync(join(tmpdir(), "jianbing-poems-"));
  try {
    const file = join(dir, "delta.sql");
    writeFileSync(file, sql.join("\n") + "\n");
    wrangler(["execute", DB, where, "--yes", "--file", file], { stdio: "inherit" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`完成：${matched.length} 首，${texts.size} 句`);
}

main();
