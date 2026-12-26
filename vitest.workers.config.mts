import { readD1Migrations, cloudflareTest } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Cloudflare's official Workers Vitest integration.
 *
 * Everything under `tests/integration` runs inside workerd with real bindings
 * (D1, queues, rate limiters), and the suite uses the official helpers:
 * `applyD1Migrations`/`readD1Migrations` for schema, `createMessageBatch`/
 * `getQueueResult` for queue handlers, `createScheduledController` for cron.
 * Storage is isolated per test file (Vitest 4 model), so the migration setup
 * file runs once per file and tests share that file's database.
 */
const migrationsPath = fileURLToPath(
  new URL("./apps/edgecart/drizzle/migrations", import.meta.url)
);

export default defineConfig({
  // The Workers pool does not read the app's tsconfig, so the `@/` alias the
  // Hono server uses has to be declared here for HTTP-level tests.
  resolve: {
    alias: {
      "@/": fileURLToPath(new URL("./apps/edgecart/src/", import.meta.url)),
      // `stripe` is an app dependency, and the Workers pool resolves bare
      // specifiers from the repository root. App code resolves it through its
      // own node_modules; tests importing it directly need this alias.
      stripe: fileURLToPath(
        new URL("./apps/edgecart/node_modules/stripe", import.meta.url)
      ),
      // Same reason: the email transport imports nodemailer from app code.
      nodemailer: fileURLToPath(
        new URL("./apps/edgecart/node_modules/nodemailer", import.meta.url)
      ),
    },
  },
  plugins: [
    cloudflareTest(async () => {
      // Read migrations in Node (the plugin API is not available in workerd)
      // and hand them to the tests as a binding.
      const migrations = await readD1Migrations(migrationsPath);
      return {
        main: "./tests/integration/worker.ts",
        miniflare: {
          compatibilityDate: "2026-11-24",
          compatibilityFlags: ["nodejs_compat"],
          d1Databases: ["DB"],
          // Mirrors cloudflare.config.ts so queue producer/consumer code paths
          // can be exercised with the real binding shape.
          queueProducers: { OUTBOX_QUEUE: "edgecart-outbox" },
          // Product image uploads (the routes fail closed when unbound).
          r2Buckets: {
            UPLOADS: "edgecart-uploads",
            THEMES: "edgecart-themes",
          },
          // Email Sending is emulated locally: the outbox worker's confirmation
          // emails are captured instead of delivered.
          email: {
            send_email: [{ name: "EMAIL" }],
          },
          // The app's global middleware rate-limits before routing; without
          // these bindings every request through the real Hono app would 500.
          ratelimits: {
            EDGECART_ADMIN_BASIC_RATELIMITER: {
              namespace_id: "2001",
              simple: { limit: 1_000, period: 60 },
            },
            EDGECART_ADMIN_STRICT_RATELIMITER: {
              namespace_id: "2002",
              simple: { limit: 100, period: 60 },
            },
          },
          bindings: {
            TEST_MIGRATIONS: migrations,
            EMAIL_FROM: "orders@example.com",
            UPLOAD_CLEANUP_DRY_RUN: "false",
            THEME_PREVIEW_SECRET: "test-theme-preview-secret",
            // Lets the buyer order-page reveal test exercise the configured-
            // encryption path end to end.
            GIFT_CARD_ENCRYPTION_KEY: "unit-test-gift-card-key",
          },
        },
      };
    }),
  ],
  test: {
    include: ["tests/integration/**/*.test.ts"],
    setupFiles: ["./tests/integration/setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
