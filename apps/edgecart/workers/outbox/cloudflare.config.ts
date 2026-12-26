import { bindings, defineConfig, defineWorker, triggers } from "cf/config";
import { pluginKernel } from "../../../edgecart-plugins/cloudflare.config.ts";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export const outbox = defineWorker({
  name: "edgecart-outbox",
  compatibilityDate: "2026-11-24",
  compatibilityFlags: ["nodejs_compat"],
  entrypoint,
  observability: {
    enabled: true,
  },
  triggers: [
    triggers.queue({
      name: "edgecart-outbox",
      maxRetries: 5,
      deadLetterQueue: "edgecart-outbox-dlq",
    }),
    triggers.scheduled({
      schedule: "* * * * *",
    }),
  ],
  env: {
    DB: bindings.d1({
      name: "edgecart",
      id: "ae91017b-8b0f-4ae5-a20e-d09a5be4438f",
    }),
    UPLOADS: bindings.r2({
      name: "edgecart-uploads",
    }),
    OUTBOX_QUEUE: bindings.queue({
      name: "edgecart-outbox",
    }),
    EMAIL: bindings.sendEmail(),
    PLUGIN_KERNEL: bindings.worker({
      worker: pluginKernel,
      exportName: "PluginKernel",
    }),
    MARKETPLACE_ORIGIN: bindings.text("http://localhost:8787"),
    MARKETPLACE_TRUSTED_KEYS: bindings.text("{}"),
    EDGECART_VERSION: bindings.text("0.1.0"),
    BETTER_AUTH_URL: bindings.secret(),
    BETTER_AUTH_SECRET: bindings.secret(),
    SMTP_HOST: bindings.secret(),
    SMTP_PORT: bindings.secret(),
    SMTP_USER: bindings.secret(),
    SMTP_PASS: bindings.secret(),
    SMTP_SECURE: bindings.secret(),
    EMAIL_FROM: bindings.secret(),
    STOREFRONT_URL: bindings.secret(),
    GIFT_CARD_ENCRYPTION_KEY: bindings.secret(),
    GIFT_CARD_ENCRYPTION_KEY_PREVIOUS: bindings.secret(),
    MARKETPLACE_TOKEN_KEY: bindings.secret(),
    MARKETPLACE_TOKEN_KEY_PREVIOUS: bindings.secret(),
  },
});

export default defineConfig({ worker: outbox });
