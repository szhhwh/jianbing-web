// 将 data/poems-full.json.gz 同步到 D1 诗词库（jianbing-poems）。
// 本地库直接批量写入 Wrangler 的 SQLite 文件；远程库生成完整重建 SQL 后导入。
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { cfEnv } from "./cf-env.mjs";

const DB = "jianbing-poems";
const CORPUS = "data/poems-full.json.gz";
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

function loadCorpus() {
  if (!existsSync(CORPUS)) {
    throw new Error(`缺少 ${CORPUS}，请先运行 node scripts/build-poems.mjs`);
  }
  const corpus = JSON.parse(gunzipSync(readFileSync(CORPUS)));
  if (!corpus.version || !Array.isArray(corpus.poems)) throw new Error("词库缺少版本或诗词");
  const incoming = corpus.poems.map(([title, author, dynasty, source, lines]) => ({
    title,
    author,
    dynasty,
    source,
    lines,
  }));
  const texts = new Set();
  let occurrences = 0;
  for (const poem of incoming) {
    if (!poem.lines.length) throw new Error(`作品缺少诗句：${poem.title}`);
    for (const text of poem.lines) {
      if (!text) throw new Error(`词库包含空诗句：${poem.title}`);
      texts.add(text);
      occurrences++;
    }
  }
  return { version: corpus.version, incoming, texts, occurrences };
}

const literal = (value) => typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`;
// 与 worker/poems.ts 一致：每个汉字 → "x" + 码位十六进制（FTS5 ascii 词元）。
const tokens = (text) => Array.from(text, (ch) => "x" + ch.codePointAt(0).toString(16)).join(" ");

function findLocalDatabase() {
  const dir = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
  if (!existsSync(dir)) throw new Error("找不到本地 D1 目录，请先执行迁移");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sqlite") && name !== "metadata.sqlite")
    .map((name) => join(dir, name))
    .find((file) => {
      const db = new DatabaseSync(file);
      try {
        return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'poem_lines'").get());
      } finally {
        db.close();
      }
    });
}

function seedLocal(version, incoming, texts, occurrences) {
  const file = findLocalDatabase();
  if (!file) throw new Error("找不到本地诗词库，请先执行迁移");
  const db = new DatabaseSync(file);
  try {
    const current = db.prepare("SELECT value FROM poem_meta WHERE key = 'version'").get();
    if (current?.value === version) {
      console.log(`本地诗词库已是最新版本 ${version}`);
      return;
    }

    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("BEGIN IMMEDIATE");
    db.exec("INSERT INTO poem_fts(poem_fts) VALUES('delete-all')");
    db.exec("DELETE FROM poem_line_links");
    db.exec("DELETE FROM poem_lines; DELETE FROM poems; DELETE FROM poem_meta");
    db.exec("COMMIT");

    const insertPoem = db.prepare("INSERT INTO poems (id, title, author, dynasty, source) VALUES (?, ?, ?, ?, ?)");
    const insertLine = db.prepare("INSERT INTO poem_lines (id, poem_id, seq, text) VALUES (?, ?, ?, ?)");
    const insertLink = db.prepare("INSERT INTO poem_line_links (poem_id, line_id, seq) VALUES (?, ?, ?)");
    const insertFts = db.prepare("INSERT INTO poem_fts (rowid, chars) VALUES (?, ?)");
    const insertMeta = db.prepare("INSERT INTO poem_meta (key, value) VALUES (?, ?)");

    let poemId = 0;
    let lineId = 0;
    let linkCount = 0;
    const lineIds = new Map();
    db.exec("BEGIN");
    for (const poem of incoming) {
      poemId++;
      insertPoem.run(poemId, poem.title, poem.author, poem.dynasty, poem.source);
      poem.lines.forEach((text, seq) => {
        let id = lineIds.get(text);
        if (id === undefined) {
          id = ++lineId;
          lineIds.set(text, id);
          insertLine.run(id, poemId, seq, text);
          insertFts.run(id, tokens(text));
        }
        insertLink.run(poemId, id, seq);
        linkCount++;
      });
      if (poemId % 50000 === 0) {
        db.exec("COMMIT");
        db.exec("BEGIN");
        console.log(`已写入 ${poemId} 首 / ${linkCount} 条篇目诗句`);
      }
    }
    insertMeta.run("version", version);
    insertMeta.run("lines", String(texts.size));
    insertMeta.run("line_links", String(occurrences));
    db.exec("COMMIT");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    db.close();
  }
  console.log(`本地诗词库完成：${incoming.length} 首，${texts.size} 句唯一正文，${occurrences} 条篇目诗句，版本 ${version}`);
  const [result] = JSON.parse(
    wrangler([
      "execute",
      DB,
      where,
      "--json",
      "--command",
      "SELECT (SELECT count(*) FROM poems) AS poems, (SELECT count(*) FROM poem_lines) AS lines, (SELECT count(*) FROM poem_line_links) AS line_links, (SELECT value FROM poem_meta WHERE key = 'version') AS version",
    ]),
  );
  console.log(result.results[0]);
}

async function seedRemote(version, incoming, texts, occurrences) {
  const current = query("SELECT value FROM poem_meta WHERE key = 'version'")[0]?.value;
  if (current === version) {
    console.log(`远程诗词库已是最新版本 ${version}`);
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), "jianbing-poems-"));
  const file = join(dir, "rebuild.sql");
  const stream = createWriteStream(file);
  const write = async (text) => {
    if (!stream.write(text)) await once(stream, "drain");
  };
  const flush = async (table, columns, rows) => {
    for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
      const values = rows.slice(i, i + ROWS_PER_STATEMENT).map((row) => `(${row.map(literal).join(",")})`);
      await write(`INSERT INTO ${table} (${columns}) VALUES ${values.join(",\n")};\n`);
    }
    rows.length = 0;
  };

  try {
    await write(
      "INSERT INTO poem_fts(poem_fts) VALUES('delete-all');\n" +
        "DELETE FROM poem_line_links;\n" +
        "DELETE FROM poem_lines;\n" +
        "DELETE FROM poems;\n" +
        "DELETE FROM poem_meta;\n",
    );
    let poemId = 0;
    let lineId = 0;
    let linkCount = 0;
    const lineIds = new Map();
    const poemRows = [];
    const lineRows = [];
    const linkRows = [];
    const ftsRows = [];
    for (const poem of incoming) {
      poemId++;
      poemRows.push([poemId, poem.title, poem.author, poem.dynasty, poem.source]);
      poem.lines.forEach((text, seq) => {
        let id = lineIds.get(text);
        if (id === undefined) {
          id = ++lineId;
          lineIds.set(text, id);
          lineRows.push([id, poemId, seq, text]);
          ftsRows.push([id, tokens(text)]);
        }
        linkRows.push([poemId, id, seq]);
        linkCount++;
      });
      if (poemId % 1000 === 0) {
        await flush("poems", "id, title, author, dynasty, source", poemRows);
        await flush("poem_lines", "id, poem_id, seq, text", lineRows);
        await flush("poem_line_links", "poem_id, line_id, seq", linkRows);
        await flush("poem_fts", "rowid, chars", ftsRows);
      }
    }
    await flush("poems", "id, title, author, dynasty, source", poemRows);
    await flush("poem_lines", "id, poem_id, seq, text", lineRows);
    await flush("poem_line_links", "poem_id, line_id, seq", linkRows);
    await flush("poem_fts", "rowid, chars", ftsRows);
    if (lineId !== texts.size) throw new Error(`唯一诗句数量不一致：${lineId} != ${texts.size}`);
    if (linkCount !== occurrences) throw new Error(`篇目诗句数量不一致：${linkCount} != ${occurrences}`);
    await write(
      `INSERT INTO poem_meta (key, value) VALUES ('version', ${literal(version)}), ` +
        `('lines', ${literal(String(texts.size))}), ('line_links', ${literal(String(occurrences))});\n`,
    );
    stream.end();
    await once(stream, "finish");
    console.log(`远程全量重建：${incoming.length} 首，${texts.size} 句唯一正文，${occurrences} 条篇目诗句`);
    wrangler(["execute", DB, where, "--yes", "--file", file], { stdio: "inherit" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const { version, incoming, texts, occurrences } = loadCorpus();
  wrangler(["migrations", "apply", DB, where], { stdio: "inherit" });
  if (where === "--local") seedLocal(version, incoming, texts, occurrences);
  else await seedRemote(version, incoming, texts, occurrences);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
