import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => {
      const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
      const poemMigrations = await readD1Migrations(path.join(import.meta.dirname, "migrations-poems"));
      return {
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            TEST_POEM_MIGRATIONS: poemMigrations,
            TURNSTILE_SITE_KEY: "test-site-key",
            TURNSTILE_SECRET_KEY: "test-secret-key",
          },
          outboundService: async (request) => {
            if (request.url !== "https://challenges.cloudflare.com/turnstile/v0/siteverify" || request.method !== "POST") {
              throw new Error(`Unexpected outbound request: ${request.method} ${request.url}`);
            }
            const form = new URLSearchParams(await request.text());
            if (form.get("secret") !== "test-secret-key") {
              return Response.json({ success: false, "error-codes": ["invalid-input-secret"] });
            }
            const token = form.get("response");
            if (token === "turnstile-unavailable") return new Response(null, { status: 503 });
            if (token === "turnstile-valid") return Response.json({ success: true });
            return Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] });
          },
        },
      };
    }),
  ],
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
  },
});
