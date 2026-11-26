import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

/**
 * Applies the real Drizzle migrations once per test file.
 *
 * Storage is isolated per test file in the Workers Vitest integration, so this
 * setup file sees an empty database and is the only place migrations run.
 * `TEST_MIGRATIONS` is injected by `vitest.workers.config.mts` using the
 * official `readD1Migrations()` helper.
 */
const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] })
  .TEST_MIGRATIONS;

if (!Array.isArray(migrations) || migrations.length === 0) {
  throw new Error(
    "TEST_MIGRATIONS is missing: check the bindings in vitest.workers.config.mts"
  );
}

await applyD1Migrations(env.DB, migrations);
