import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // The Workers pool does not read the app's tsconfig, so the `@/` alias the
  // Hono server uses has to be declared here for HTTP-level tests.
  resolve: {
    alias: {
      "@/": fileURLToPath(new URL("./apps/edgecart/src/", import.meta.url)),
    },
  },
  plugins: [
    cloudflareTest({
      main: "./tests/integration/worker.ts",
      miniflare: {
        compatibilityDate: "2026-11-24",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: ["DB"],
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
      },
    }),
  ],
  test: {
    include: ["tests/integration/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
