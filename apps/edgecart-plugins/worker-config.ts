import { bindings } from "cf/config";

export function pluginKernelConfig() {
  return {
    name: "edgecart-plugins",
    compatibilityDate: "2026-11-24",
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
    },
    env: {
      DB: bindings.d1({
        name: "edgecart",
        id: "ae91017b-8b0f-4ae5-a20e-d09a5be4438f",
      }),
      PLUGIN_BUNDLES: bindings.r2({
        name: "edgecart-plugin-bundles",
      }),
      LOADER: bindings.workerLoader(),
      PLUGIN_COMPATIBILITY_DATE: bindings.text("2026-11-24"),
      MARKETPLACE_TRUSTED_KEYS: bindings.text("{}"),
      EDGECART_VERSION: bindings.text("0.1.0"),
      TOKEN_SECRET: bindings.secret(),
      PLUGIN_ENCRYPTION_KEY: bindings.secret(),
      PLUGIN_ENCRYPTION_KEY_PREVIOUS: bindings.secret(),
    },
  };
}
