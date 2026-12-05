-- 诗词库：只读参考数据，由 scripts/seed-poems.mjs 从 data/poems-full.json.gz 导入，可随时整体重建

CREATE TABLE poems (
  id      INTEGER PRIMARY KEY,
  title   TEXT NOT NULL,
  author  TEXT NOT NULL,
  dynasty TEXT NOT NULL,
  source  TEXT NOT NULL
);

-- 唯一的诗句正文。id 越小越常见，查询时作为热度排序；
-- 一首作品的完整顺序（含复用句）见 poem_line_links。
CREATE TABLE poem_lines (
  id      INTEGER PRIMARY KEY,
  poem_id INTEGER NOT NULL,
  seq     INTEGER NOT NULL,
  text    TEXT NOT NULL
);
CREATE INDEX poem_lines_poem ON poem_lines (poem_id, seq);

-- 逐字倒排索引。每个汉字编码为一个 ASCII 词元（"x" + 码位十六进制），
-- 这样不依赖分词器对中文的处理，短语查询即“连续子串”。rowid = poem_lines.id
CREATE VIRTUAL TABLE poem_fts USING fts5 (chars, content = '', tokenize = 'ascii');

CREATE TABLE poem_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
