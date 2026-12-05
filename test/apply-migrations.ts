import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

const m = env as unknown as { TEST_MIGRATIONS: D1Migration[]; TEST_POEM_MIGRATIONS: D1Migration[] };
await applyD1Migrations(env.DB, m.TEST_MIGRATIONS);
await applyD1Migrations(env.POEMS, m.TEST_POEM_MIGRATIONS);
