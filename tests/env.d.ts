/// <reference types="@cloudflare/vitest-plugin/types" />
/// <reference path="../apps/edgecart/node_modules/vite/client.d.ts" />

import type { D1Migration } from "cloudflare:test";

declare global {
  interface Env {
    /** Injected by `vitest.workers.config.mts` via `readD1Migrations()`. */
    TEST_MIGRATIONS: D1Migration[];
  }

  namespace Cloudflare {
    interface Env {
      /** Injected by `vitest.workers.config.mts` via `readD1Migrations()`. */
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
