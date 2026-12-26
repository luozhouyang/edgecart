import { bindings, defineConfig } from "cf/config";
import { pluginKernel } from "../edgecart-plugins/cloudflare.config.ts";

export default defineConfig({
  worker: {
    name: "edgecart",
    compatibilityDate: "2026-11-24",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "@tanstack/react-start/server-entry",
    observability: {
      enabled: true,
    },
    env: {
      MARKETPLACE_ORIGIN: bindings.text("http://localhost:8787"),
      MARKETPLACE_TRUSTED_KEYS: bindings.text("{}"),
      EDGECART_VERSION: bindings.text("0.1.0"),
      DB: bindings.d1({
        name: "edgecart",
        id: "ae91017b-8b0f-4ae5-a20e-d09a5be4438f",
      }),
      UPLOADS: bindings.r2({
        name: "edgecart-uploads",
      }),
      THEMES: bindings.r2({
        name: "edgecart-themes",
      }),
      OUTBOX_QUEUE: bindings.queue({
        name: "edgecart-outbox",
      }),
      EMAIL: bindings.sendEmail(),
      PLUGIN_KERNEL: bindings.worker({
        worker: pluginKernel,
        exportName: "PluginKernel",
      }),
      EDGECART_ADMIN_BASIC_RATELIMITER: bindings.rateLimit({
        namespace: "2001",
        simple: {
          period: 60,
          limit: 100,
        },
      }),
      EDGECART_ADMIN_STRICT_RATELIMITER: bindings.rateLimit({
        namespace: "2002",
        simple: {
          period: 60,
          limit: 3,
        },
      }),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.secret(),
      TRUSTED_ORIGINS: bindings.secret(),
      GITHUB_CLIENT_ID: bindings.secret(),
      GITHUB_CLIENT_SECRET: bindings.secret(),
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      SMTP_HOST: bindings.secret(),
      SMTP_PORT: bindings.secret(),
      SMTP_USER: bindings.secret(),
      SMTP_PASS: bindings.secret(),
      SMTP_SECURE: bindings.secret(),
      EMAIL_FROM: bindings.secret(),
      STOREFRONT_URL: bindings.secret(),
      PAYMENT_WEBHOOK_SECRET: bindings.secret(),
      STRIPE_SECRET_KEY: bindings.secret(),
      STRIPE_WEBHOOK_SECRET: bindings.secret(),
      STRIPE_PUBLISHABLE_KEY: bindings.secret(),
      PLUGIN_ASSETS_ORIGIN: bindings.secret(),
      PLATFORM_ADMIN_EMAILS: bindings.secret(),
      MARKETPLACE_TOKEN_KEY: bindings.secret(),
      MARKETPLACE_TOKEN_KEY_PREVIOUS: bindings.secret(),
      GIFT_CARD_ENCRYPTION_KEY: bindings.secret(),
      GIFT_CARD_ENCRYPTION_KEY_PREVIOUS: bindings.secret(),
      THEME_PREVIEW_SECRET: bindings.secret(),
      THEME_ENGINE: bindings.secret(),
    },
  },
});
