import { bindings, defineConfig, defineWorker } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export const pluginAssets = defineWorker({
  name: "edgecart-plugin-assets",
  compatibilityDate: "2026-11-24",
  compatibilityFlags: ["nodejs_compat"],
  entrypoint,
  observability: {
    enabled: true,
  },
  env: {
    ASSETS: bindings.r2({
      name: "edgecart-plugin-assets",
    }),
    STOREFRONT_ORIGINS: bindings.text("'self'"),
  },
});

export default defineConfig({ worker: pluginAssets });
