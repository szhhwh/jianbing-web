// 诗句提示：在 D1 诗词库（POEMS）里按“输入的字”查找可能想写的诗句
import type { PoemSuggestion } from "../shared/protocol";

const HAN = /^\p{Script=Han}$/u;
const MAX_QUERY = 20;
const MAX_RESULTS = 20;
/** 排序规则或诗词库变化时加一，使边缘缓存失效 */
export const SUGGEST_REV = 2;

/** 与 scripts/seed-poems.mjs 一致：每个汉字 → "x" + 码位十六进制（FTS5 ascii 词元） */
export function token(ch: string) {
  return "x" + ch.codePointAt(0)!.toString(16);
}

/** 只保留汉字（输入法拼写中的字母、标点都去掉），最多 20 个 */
export function hanChars(s: string): string[] {
  return Array.from(s.normalize("NFC"))
    .filter((c) => HAN.test(c))
    .slice(0, MAX_QUERY);
}

type Row = { id: number; text: string; title: string; author: string; dynasty: string };

const SELECT = `SELECT l.id, l.text, p.title, p.author, p.dynasty
  FROM m JOIN poem_lines l ON l.id = m.id JOIN poems p ON p.id = l.poem_id`;

function isSubsequence(q: string[], t: string[]) {
  let i = 0;
  for (const c of t) if (c === q[i]) i++;
  return i === q.length;
}

/**
 * 查找候选诗句并排序。
 * - q：用户已输入的字（可以不连续、可以有错字）；
 * - must：必须包含的字（“接字”时盘面上的那个字），可为空。
 * 排序：完全相同 > 以输入开头 > 连续包含 > 按顺序包含 > 包含全部字 > 包含大部分字；同档按诗句热度（id）。
 */
export async function suggestPoems(db: D1Database, q: string[], must: string | null): Promise<PoemSuggestion[]> {
  const distinct = [...new Set(must ? [...q, must] : q)];
  if (distinct.length === 0) return [];
  const mustTok = must && !q.includes(must) ? ` AND ${token(must)}` : "";

  const stmts: D1PreparedStatement[] = [];
  // 1. 连续子串（短语）
  if (q.length >= 2) {
    stmts.push(
      db
        .prepare(
          `WITH m AS (SELECT rowid AS id FROM poem_fts WHERE poem_fts MATCH ?1 ORDER BY rowid LIMIT 40) ${SELECT}`,
        )
        .bind(`"${q.map(token).join(" ")}"${mustTok}`),
    );
  }
  // 2. 包含全部字。空输入接字只按 ID 排序，语料已按句去重。
  const allLimit = q.length === 0 ? MAX_RESULTS : 150;
  stmts.push(
    db
      .prepare(`WITH m AS (SELECT rowid AS id FROM poem_fts WHERE poem_fts MATCH ?1 ORDER BY rowid LIMIT ?2) ${SELECT}`)
      .bind(distinct.map(token).join(" "), allLimit),
  );
  // 3. 包含部分字（容错：记错一两个字时也能找到），按 bm25 相关度
  const qDistinct = [...new Set(q)];
  if (qDistinct.length >= 3) {
    stmts.push(
      db
        .prepare(
          `WITH m AS (SELECT rowid AS id FROM poem_fts WHERE poem_fts MATCH ?1 ORDER BY rank LIMIT 80) ${SELECT}`,
        )
        .bind(`(${qDistinct.map(token).join(" OR ")})${must ? ` AND ${token(must)}` : ""}`),
    );
  }

  const results = await db.batch<Row>(stmts);
  const rows = new Map<number, Row>();
  for (const r of results) for (const row of r.results) rows.set(row.id, row);

  const qs = q.join("");
  const minHits = qDistinct.length <= 2 ? qDistinct.length : Math.max(2, Math.ceil(qDistinct.length * 0.6));
  const scored: Array<{ row: Row; score: number }> = [];
  for (const row of rows.values()) {
    const t = Array.from(row.text);
    if (must && !t.includes(must)) continue;
    let score: number;
    if (qs && row.text === qs) score = 1000;
    else if (qs && row.text.startsWith(qs)) score = 800;
    else if (qs && row.text.includes(qs)) score = 600;
    else if (q.length && isSubsequence(q, t)) score = 400;
    else {
      const hits = qDistinct.filter((c) => t.includes(c)).length;
      if (hits < minHits) continue;
      score = qDistinct.length ? (hits / qDistinct.length) * 300 : 300;
    }
    scored.push({ row, score });
  }
  scored.sort((a, b) => b.score - a.score || a.row.id - b.row.id);

  const seen = new Set<string>();
  const out: PoemSuggestion[] = [];
  for (const { row } of scored) {
    if (seen.has(row.text)) continue;
    seen.add(row.text);
    out.push({ text: row.text, title: row.title, author: row.author, dynasty: row.dynasty });
    if (out.length >= MAX_RESULTS) break;
  }
  return out;
}
