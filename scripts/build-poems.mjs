// 构建基础诗词库 data/poems.json
// 数据来源：https://github.com/chinese-poetry/chinese-poetry （MIT），固定到某个提交以便复现。
// 繁体来源用 opencc-js 转为简体；诗按标点切成“句”，只保留 2–20 个汉字的句子，全库按句去重。
// 用法：node scripts/build-poems.mjs   （原始文件缓存在 .cache/poems-raw）
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import OpenCC from "opencc-js";

const COMMIT = "b8594f81a89752241442f2ce267d6f66f96704ee";
const RAW = `https://raw.githubusercontent.com/chinese-poetry/chinese-poetry/${COMMIT}`;
const CACHE = ".cache/poems-raw";

const t2s = OpenCC.Converter({ from: "t", to: "cn" });
const HAN = /^\p{Script=Han}$/u;

async function load(file) {
  mkdirSync(CACHE, { recursive: true });
  const local = path.join(CACHE, file.replaceAll("/", "_"));
  if (!existsSync(local)) {
    const url = `${RAW}/${file.split("/").map(encodeURIComponent).join("/")}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`下载失败 ${res.status} ${url}`);
    writeFileSync(local, await res.text());
    console.log("下载", file);
  }
  return JSON.parse(readFileSync(local, "utf8"));
}

/** 段落 → 句子数组（去掉括号注释，按标点/空白切分，只留纯汉字 2–20 字的句子） */
function clauses(paragraphs, convert) {
  const out = [];
  for (let p of paragraphs) {
    // 简体来源里偶有残留的繁体“後/習”，单独修正（不整体转换，以免误改“乾坤”“沈”等）
    p = convert ? t2s(p) : p.replace(/後/g, "后").replace(/習/g, "习");
    p = p.normalize("NFC").replace(/[（(〔\[【][^）)〕\]】]*[）)〕\]】]/g, "");
    for (const part of p.split(/[\s\p{P}　]+/u)) {
      const chars = Array.from(part);
      if (chars.length < 2 || chars.length > 20) continue;
      if (!chars.every((c) => HAN.test(c))) continue;
      out.push(part);
    }
  }
  return out;
}

const poems = [];
const seenLine = new Set();
const seenPoem = new Set();
const stats = {};

function add(source, { title, author, dynasty, paragraphs, convert = false }) {
  if (convert) {
    title = t2s(title);
    author = t2s(author);
  }
  title = title.trim() || "无题";
  author = author.trim() || "佚名";
  const all = [...new Set(clauses(paragraphs, convert))];
  const key = `${title}|${author}|${all[0]}`;
  if (seenPoem.has(key)) return;
  const lines = all.filter((l) => !seenLine.has(l));
  if (lines.length === 0) return;
  seenPoem.add(key);
  lines.forEach((l) => seenLine.add(l));
  poems.push([title, author, dynasty, source, lines]);
  stats[source] = stats[source] ?? { poems: 0, lines: 0 };
  stats[source].poems++;
  stats[source].lines += lines.length;
}

/** “（唐）孟浩然” → ["唐", "孟浩然"] */
function splitAuthor(s) {
  const m = s.match(/^[（(]([^）)]+)[）)](.*)$/);
  return m ? [m[1].trim(), m[2].trim()] : ["", s.trim()];
}

// 顺序即热度：越靠前的来源，句子 id 越小，在提示里越靠前
const tssbs = await load("蒙学/tangshisanbaishou.json");
for (const group of tssbs.content)
  for (const p of group.content)
    add("唐诗三百首", { title: p.chapter, author: p.author, dynasty: "唐", paragraphs: p.paragraphs, convert: true });

const qjs = await load("蒙学/qianjiashi.json");
for (const group of qjs.content)
  for (const p of group.content) {
    const [dynasty, author] = splitAuthor(t2s(p.author));
    add("千家诗", { title: p.chapter, author, dynasty: dynasty || "宋", paragraphs: p.paragraphs, convert: true });
  }

for (const p of await load("宋词/宋词三百首.json"))
  add("宋词三百首", { title: p.rhythmic, author: p.author, dynasty: "宋", paragraphs: p.paragraphs });

for (const p of await load("全唐诗/唐诗三百首.json"))
  add("唐诗三百首", { title: p.title, author: p.author, dynasty: "唐", paragraphs: p.paragraphs, convert: true });

for (const p of await load("诗经/shijing.json"))
  add("诗经", { title: p.title, author: "佚名", dynasty: "先秦", paragraphs: p.content });

for (const p of await load("楚辞/chuci.json"))
  add("楚辞", {
    title: p.title,
    author: p.author,
    dynasty: ["屈原", "宋玉", "景差"].includes(p.author) ? "先秦" : "汉",
    paragraphs: p.content,
  });

for (const p of await load("纳兰性德/纳兰性德诗集.json"))
  add("纳兰性德诗集", { title: p.title, author: p.author, dynasty: "清", paragraphs: p.para });

for (const p of await load("曹操诗集/caocao.json"))
  add("曹操诗集", { title: p.title, author: "曹操", dynasty: "汉", paragraphs: p.paragraphs });

const body = JSON.stringify(poems);
const version = createHash("sha256").update(body).digest("hex").slice(0, 16);
mkdirSync("data", { recursive: true });
writeFileSync(
  "data/poems.json",
  `{"version":"${version}","source":"chinese-poetry@${COMMIT.slice(0, 7)}","format":["title","author","dynasty","source","lines"],"poems":[\n${poems.map((p) => JSON.stringify(p)).join(",\n")}\n]}\n`,
);
console.table(stats);
console.log(`共 ${poems.length} 首，${seenLine.size} 句，版本 ${version}`);
