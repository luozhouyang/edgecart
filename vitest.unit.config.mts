import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Cloudflare's official Workers Vitest integration for the unit suite.
 *
 * These tests exercise pure service logic (money, totals, pricing rules,
 * promotions, ISO country data) plus a couple of hand-built `db` fakes, so
 * they run inside workerd with no schema setup: the D1 binding is present for
 * the rare code path that reaches it, but nothing is migrated or seeded.
 */
export default defineConfig({
  // Mirrors `vitest.workers.config.mts`: the Workers pool resolves bare
  // specifiers from the repository root, and app code uses the `@/` alias.
  resolve: {
    alias: {
      "@/": fileURLToPath(new URL("./apps/edgecart/src/", import.meta.url)),
      stripe: fileURLToPath(
        new URL("./apps/edgecart/node_modules/stripe", import.meta.url)
      ),
    },
  },
  plugins: [
    cloudflareTest({
      main: "./tests/integration/worker.ts",
      miniflare: {
        compatibilityDate: "2026-11-24",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: ["DB"],
        bindings: {
          THEME_PREVIEW_SECRET: "test-theme-preview-secret",
        },
        // Global middleware in the app rate-limits before routing; keep the
        // bindings in place so any imported app module sees the real shape.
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
      },
    }),
  ],
  test: {
    include: ["tests/unit/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
