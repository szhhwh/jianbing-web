// 构建诗词库。
// 来源：
// - chinese-poetry（MIT）：唐诗三百首、千家诗、宋词三百首、诗经、楚辞等选集，用于保留常用诗句的优先级。
// - Werneror/Poetry（MIT）：先秦至清的诗集，按朝代分文件。
// 繁体统一转为简体；只收录整首都能完整切分的作品，避免为了去重而截断诗句。
// 全量数据写入 data/poems-full.json.gz（供服务端 D1 导入），另生成较小的 data/poems.json 供游客离线使用。
// 用法：node scripts/build-poems.mjs
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import path from "node:path";
import OpenCC from "opencc-js";

const CURATED_COMMIT = "b8594f81a89752241442f2ce267d6f66f96704ee";
const CURATED_RAW = `https://raw.githubusercontent.com/chinese-poetry/chinese-poetry/${CURATED_COMMIT}`;
const WERNER_COMMIT = "4cfe49c06858e00d15f84d192fe5294295f79689";
const WERNER_RAW = `https://raw.githubusercontent.com/Werneror/Poetry/${WERNER_COMMIT}`;
const CACHE = ".cache/poems-raw";
const WERNER_CACHE = path.join(CACHE, "werner");
const FULL_FILE = "data/poems-full.json.gz";
const GUEST_FILE = "data/poems.json";
const GUEST_LINES = 30000;
const TARGET_POEMS = 500000;

const t2s = OpenCC.Converter({ from: "t", to: "cn" });
const HAN = /^\p{Script=Han}$/u;
const BAD = /[?□■�{}\[\]…〓]/u;
const PRIVATE = /\p{Co}/u;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;
const ANNOTATION = /[（(〔\[【][^）)〕\]】]*[）)〕\]】]/g;
const TITLE_MARK = /[《》〈〉“”‘’「」『』]/g;
const FRAGMENT = /^(?:句(?:[\s：:]|$)|(?:残句|断句|佚句|缺句|零句|摘句)(?:\s|$))/u;

// 已核对的上游开放 PR 修正，作为本地覆盖，避免依赖尚未合并的分支：
// chinese-poetry #419/#431/#378/#379/#384/#385、Werneror/Poetry #11。
const LINE_FIXES = new Map([
  ["雪中谁寄锦书来", "云中谁寄锦书来"],
  ["床前看月光", "床前明月光"],
  ["举头望山月", "举头望明月"],
  ["却道故心人易变", "却道故人心易变"],
  ["露幽草", "露漙幽草"],
  ["隠隠飞桥隔野烟", "隐隐飞桥隔野烟"],
]);
const TITLE_FIXES = new Map([["杜少府之任蜀州", "送杜少府之任蜀州"]]);

async function download(url, local) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载失败 ${res.status} ${url}`);
  await writeFile(local, await res.text());
  console.log("下载", path.basename(local));
}

async function loadCurated(file) {
  mkdirSync(CACHE, { recursive: true });
  const local = path.join(CACHE, file.replaceAll("/", "_"));
  if (!existsSync(local)) {
    await download(`${CURATED_RAW}/${file.split("/").map(encodeURIComponent).join("/")}`, local);
  }
  return JSON.parse(readFileSync(local, "utf8"));
}

async function loadWerner(file) {
  mkdirSync(WERNER_CACHE, { recursive: true });
  const local = path.join(WERNER_CACHE, file);
  if (!existsSync(local)) await download(`${WERNER_RAW}/${encodeURIComponent(file)}`, local);
  return readFileSync(local, "utf8");
}

async function writeFile(file, text) {
  const stream = createWriteStream(file);
  stream.end(text);
  await once(stream, "finish");
}

/** 逐行解析 CSV。上游每个记录占一行，内容字段允许逗号和转义双引号。 */
function parseCsvLine(line) {
  const fields = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          value += '"';
          i++;
        } else quoted = false;
      } else value += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      fields.push(value);
      value = "";
    } else value += ch;
  }
  fields.push(value);
  return fields;
}

function* csvRows(text) {
  let first = true;
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (first) {
      first = false;
      continue;
    }
    yield parseCsvLine(line.replace(/\r$/, ""));
  }
}

/** 去掉括注，按标点/空白切成句子；每个非空片段都必须完整保留。 */
function normalizeContent(text) {
  return t2s(text.normalize("NFC").replace(ANNOTATION, "").replace(TITLE_MARK, ""));
}

function clauses(text) {
  return text
    .split(/[\s,，.。!！?？;；:：、—–~～]+/u)
    .filter(Boolean)
    .map((line) => LINE_FIXES.get(line) ?? line);
}

function cleanMeta(value) {
  const text = t2s(String(value ?? "").normalize("NFC").replace(ANNOTATION, "")).trim();
  if (!text || BAD.test(text) || PRIVATE.test(text) || CONTROL.test(text)) return "";
  return text;
}

const poems = [];
const seenPoem = new Set();
const seenContent = new Set();
const seenLine = new Set();
const stats = new Map();
let lineCount = 0;

function stat(source) {
  let value = stats.get(source);
  if (!value) {
    value = { considered: 0, accepted: 0, rejected: {} };
    stats.set(source, value);
  }
  return value;
}

function reject(source, reason) {
  const value = stat(source);
  value.considered++;
  value.rejected[reason] = (value.rejected[reason] ?? 0) + 1;
}

function add(source, { title, author, dynasty, paragraphs }) {
  const value = stat(source);
  const rawTitle = cleanMeta(title);
  const cleanTitle = TITLE_FIXES.get(rawTitle) ?? rawTitle;
  const cleanAuthor = cleanMeta(author) || "佚名";
  if (FRAGMENT.test(cleanTitle)) return reject(source, "fragment");
  const text = normalizeContent(paragraphs.join("\n"));
  if (BAD.test(text) || PRIVATE.test(text) || CONTROL.test(text)) return reject(source, "bad-char");
  const parts = clauses(text);
  if (parts.length === 0) return reject(source, "empty");
  for (const part of parts) {
    if (BAD.test(part) || PRIVATE.test(part) || CONTROL.test(part)) return reject(source, "bad-char");
    if (!Array.from(part).every((ch) => HAN.test(ch))) return reject(source, "non-han");
    const length = Array.from(part).length;
    if (length < 2 || length > 20) return reject(source, "line-length");
  }
  const contentKey = parts.join("\u0000");
  if (seenContent.has(contentKey)) return reject(source, "duplicate-content");
  const keyTitle = cleanTitle.replace(/[\s\p{P}]+/gu, "");
  const key = `${keyTitle || "无题"}\u0000${cleanAuthor}\u0000${parts[0]}`;
  if (seenPoem.has(key)) return reject(source, "duplicate-poem");
  seenContent.add(contentKey);
  seenPoem.add(key);
  for (const line of parts) seenLine.add(line);
  poems.push([cleanTitle || "无题", cleanAuthor, dynasty, source, parts]);
  value.considered++;
  value.accepted++;
  lineCount += parts.length;
}

/** “（唐）孟浩然” → ["唐", "孟浩然"] */
function splitAuthor(s) {
  const m = s.match(/^[（(]([^）)]+)[）)](.*)$/);
  return m ? [m[1].trim(), m[2].trim()] : ["", s.trim()];
}

async function addCurated() {
  const tssbs = await loadCurated("蒙学/tangshisanbaishou.json");
  for (const group of tssbs.content)
    for (const p of group.content)
      add("唐诗三百首", { title: p.chapter, author: p.author, dynasty: "唐", paragraphs: p.paragraphs });

  const qjs = await loadCurated("蒙学/qianjiashi.json");
  for (const group of qjs.content)
    for (const p of group.content) {
      const [dynasty, author] = splitAuthor(t2s(p.author));
      add("千家诗", { title: p.chapter, author, dynasty: dynasty || "宋", paragraphs: p.paragraphs });
    }

  for (const p of await loadCurated("宋词/宋词三百首.json")) {
    if (p.author === "韩") p.author = "韩疁";
    if (p.author === "张") p.author = "张鎡";
    if (p.rhythmic === "满庭芳" && p.paragraphs.some((line) => line.includes("月洗高梧"))) {
      p.rhythmic = "满庭芳·促织儿";
    }
    add("宋词三百首", { title: p.rhythmic, author: p.author, dynasty: "宋", paragraphs: p.paragraphs });
  }

  for (const p of await loadCurated("全唐诗/唐诗三百首.json")) {
    if (p.title === "頌古三十二首  其二三") {
      p.title = "春怨";
      p.author = "金昌绪";
      p.paragraphs = p.paragraphs.map((line) => line.replace("幾回驚妾夢", "啼時驚妾夢"));
    }
    if (p.title === "還鄉偶書  其二" && p.author === "黄拱") p.author = "賀知章";
    if (p.title === "度南澗" && p.author === "蔡襄") {
      p.title = "桃花溪";
      p.author = "張旭";
    }
    if (p.title === "新年作" && p.author === "宋之問") p.author = "劉長卿";
    add("唐诗三百首", { title: p.title, author: p.author, dynasty: "唐", paragraphs: p.paragraphs });
  }

  for (const p of await loadCurated("诗经/shijing.json"))
    add("诗经", { title: p.title, author: "佚名", dynasty: "先秦", paragraphs: p.content });

  for (const p of await loadCurated("楚辞/chuci.json"))
    add("楚辞", {
      title: p.title,
      author: p.author,
      dynasty: ["屈原", "宋玉", "景差"].includes(p.author) ? "先秦" : "汉",
      paragraphs: p.content,
    });

  for (const p of await loadCurated("纳兰性德/纳兰性德诗集.json"))
    add("纳兰性德诗集", { title: p.title, author: p.author, dynasty: "清", paragraphs: p.para });

  for (const p of await loadCurated("曹操诗集/caocao.json"))
    add("曹操诗集", { title: p.title, author: "曹操", dynasty: "汉", paragraphs: p.paragraphs });
}

// 先秦至清。近现代、当代作品可能仍有版权，不纳入。
const WERNER_SOURCES = [
  ["先秦.csv", "先秦"],
  ["秦.csv", "秦"],
  ["汉.csv", "汉"],
  ["魏晋.csv", "魏晋"],
  ["魏晋末南北朝初.csv", "魏晋末南北朝初"],
  ["南北朝.csv", "南北朝"],
  ["隋.csv", "隋"],
  ["隋末唐初.csv", "隋末唐初"],
  ["唐.csv", "唐"],
  ["唐末宋初.csv", "唐末宋初"],
  ["宋_1.csv", "宋"],
  ["宋_2.csv", "宋"],
  ["宋_3.csv", "宋"],
  ["宋_4.csv", "宋"],
  ["宋末元初.csv", "宋末元初"],
  ["宋末金初.csv", "宋末金初"],
  ["辽.csv", "辽"],
  ["金.csv", "金"],
  ["金末元初.csv", "金末元初"],
  ["元.csv", "元"],
  ["元末明初.csv", "元末明初"],
  ["明_1.csv", "明"],
  ["明_2.csv", "明"],
  ["明_3.csv", "明"],
  ["明_4.csv", "明"],
  ["明末清初.csv", "明末清初"],
  ["清_1.csv", "清"],
  ["清_2.csv", "清"],
];

async function addWerner() {
  for (const [file, dynasty] of WERNER_SOURCES) {
    let count = 0;
    for (const row of csvRows(await loadWerner(file))) {
      if (row.length !== 4) throw new Error(`${file} 的 CSV 字段数不正确：${row.length}`);
      const [title, rowDynasty, author, content] = row;
      add(`Werneror/Poetry:${dynasty}`, {
        title,
        author,
        dynasty: rowDynasty || dynasty,
        paragraphs: [content],
      });
      count++;
    }
    console.log(`${file}: 读取 ${count} 首`);
  }
}

async function main() {
  await addCurated();
  await addWerner();

  if (poems.length < TARGET_POEMS) {
    throw new Error(`去重后只有 ${poems.length} 首，未达到 ${TARGET_POEMS} 首`);
  }

  const hash = createHash("sha256");
  for (const poem of poems) hash.update(JSON.stringify(poem)).update("\n");
  const version = hash.digest("hex").slice(0, 16);
  const source = `chinese-poetry@${CURATED_COMMIT.slice(0, 7)}+Werneror/Poetry@${WERNER_COMMIT.slice(0, 7)}`;
  const meta = {
    version,
    source,
    format: ["title", "author", "dynasty", "source", "lines"],
    scope: "先秦至清",
    count: poems.length,
    lines: seenLine.size,
    line_occurrences: lineCount,
  };

  mkdirSync("data", { recursive: true });
  await pipeline(
    Readable.from(
      (async function* () {
        yield `${JSON.stringify(meta).slice(0, -1)},"poems":[\n`;
        for (let i = 0; i < poems.length; i++) {
          yield `${JSON.stringify(poems[i])}${i === poems.length - 1 ? "" : ",\n"}`;
        }
        yield "\n]}\n";
      })(),
    ),
    createGzip({ level: 9 }),
    createWriteStream(FULL_FILE),
  );

  const guest = [];
  let guestLines = 0;
  for (const poem of poems) {
    if (guest.length > 0 && guestLines + poem[4].length > GUEST_LINES) break;
    guest.push(poem);
    guestLines += poem[4].length;
  }
  const guestMeta = { ...meta, scope: "游客离线选集", count: guest.length, lines: guestLines, line_occurrences: guestLines };
  await writeFile(GUEST_FILE, `${JSON.stringify({ ...guestMeta, poems: guest }, null, 1)}\n`);

  console.table(
    [...stats].map(([name, value]) => ({
      source: name,
      considered: value.considered,
      accepted: value.accepted,
      rejected: Object.entries(value.rejected)
        .map(([reason, count]) => `${reason}:${count}`)
        .join(" "),
    })),
  );
  console.log(`全量：${poems.length} 首，${lineCount} 句（${seenLine.size} 句唯一），版本 ${version}`);
  console.log(`游客离线：${guest.length} 首，${guestLines} 句 -> ${GUEST_FILE}`);
  console.log(`服务端数据 -> ${FULL_FILE}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
