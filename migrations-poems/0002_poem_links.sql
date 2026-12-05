-- 完整篇目中的每一句（含篇内叠句和跨作品复用），seq 为篇内顺序。
-- poem_lines 只保存唯一的诗句正文，因此提示索引不会出现重复诗句；
-- 作品完整性由这张关联表保证。

CREATE TABLE poem_line_links (
  poem_id INTEGER NOT NULL,
  line_id INTEGER NOT NULL,
  seq     INTEGER NOT NULL,
  PRIMARY KEY (poem_id, seq)
);
CREATE INDEX poem_line_links_line ON poem_line_links (line_id);
