import { readD1Migrations, cloudflareTest } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Shared setup for route-level SSR tests. Both suites run against the
 * production Worker bundle so the real router, loaders, server functions, and
 * document renderer are exercised; the engine-off build only flips the
 * `THEME_ENGINE` binding.
 */
const migrationsPath = fileURLToPath(
  new URL("./apps/edgecart/drizzle/migrations", import.meta.url)
);

export interface SsrSuiteOptions {
  engine: "on" | "off";
  include: string[];
}

export function ssrSuite({ engine, include }: SsrSuiteOptions) {
  return defineConfig({
    plugins: [
      cloudflareTest(async () => {
        const migrations = await readD1Migrations(migrationsPath);
        return {
          main: "./apps/edgecart/.cloudflare/output/v1/workers/default/bundle/index.js",
          miniflare: {
            compatibilityDate: "2026-11-24",
            compatibilityFlags: ["nodejs_compat"],
            d1Databases: ["DB"],
            r2Buckets: {
              UPLOADS: "edgecart-uploads",
              THEMES: "edgecart-themes",
            },
            bindings: {
              TEST_MIGRATIONS: migrations,
              THEME_PREVIEW_SECRET: "test-theme-preview-secret",
              EMAIL_FROM: "orders@example.com",
              ...(engine === "off" ? { THEME_ENGINE: "off" } : {}),
            },
          },
        };
      }),
    ],
    test: {
      include,
      setupFiles: ["./tests/integration/setup.ts"],
      testTimeout: 30_000,
      hookTimeout: 30_000,
    },
  });
}
