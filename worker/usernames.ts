import type { Me } from "../shared/protocol";

export async function readUsernames(db: D1Database, ids: readonly string[]): Promise<Me[]> {
  const { results } = await db.prepare(`SELECT id, username FROM users WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(ids))
    .all<Me>();
  return results;
}
