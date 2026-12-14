/**
 * Secret and RPC bindings that `wrangler types` cannot infer from
 * `wrangler.jsonc`. Infrastructure bindings (DB, R2, queues, rate limiters)
 * come from the generated `worker-configuration.d.ts`; do not redeclare them
 * here or their generated types are replaced by incompatible declarations.
 */
interface EdgeCartEnvBindings {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  /** Comma-separated browser origins allowed to call the API (CORS + Better Auth). */
  TRUSTED_ORIGINS?: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  SMTP_HOST: string;
  SMTP_PORT: string;
  SMTP_USER: string;
  SMTP_PASS: string;
  SMTP_SECURE: string;
  /**
   * Cloudflare Email Service binding. The outbox worker uses it to send
   * order confirmation emails; the main app keeps SMTP for auth mail.
   */
  EMAIL?: SendEmail;
  /** From address for transactional email (required for the EMAIL binding). */
  EMAIL_FROM?: string;
  /** Public storefront origin used in email links; falls back to store.domain. */
  STOREFRONT_URL?: string;
  PAYMENT_WEBHOOK_SECRET?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_PUBLISHABLE_KEY?: string;
  /**
   * Optional key for the encrypted copy of a gift card code. When unset, only
   * the hash is stored and administrative reveal is unavailable.
   */
  GIFT_CARD_ENCRYPTION_KEY?: string;
  /** Comma-separated predecessor keys accepted for decrypt/reveal during rotation. */
  GIFT_CARD_ENCRYPTION_KEY_PREVIOUS?: string;
  /**
   * Comma-separated Better Auth user emails allowed to operate the private
   * plugin registry. Unset means the registry API fails closed.
   */
  PLATFORM_ADMIN_EMAILS?: string;
  /**
   * Origin of the isolated plugin asset Worker (for example
   * `https://plugin-assets.example.com`). When set, relative iframe URLs in
   * storefront slots are resolved against it; otherwise they stay relative.
   */
  PLUGIN_ASSETS_ORIGIN?: string;
  /**
   * Dedicated key for encrypting marketplace access/refresh tokens at rest.
   * Falls back to BETTER_AUTH_SECRET in local development only.
   */
  MARKETPLACE_TOKEN_KEY?: string;
  MARKETPLACE_TOKEN_KEY_PREVIOUS?: string;
  /**
   * HMAC secret used to sign storefront theme preview tokens. Optional in
   * development (a fixed local value is used); required in production.
   */
  THEME_PREVIEW_SECRET?: string;
  /**
   * Theme engine kill switch. Set to "off" to render StorefrontShell without
   * loading theme templates. Storefront rendering remains SSR.
   */
  THEME_ENGINE?: string;
}

// The generated runtime declares both the global `Env` and `Cloudflare.Env`
// (the latter types `import { env } from "cloudflare:workers"`), so both must
// receive the hand-maintained bindings.
declare namespace Cloudflare {
  interface Env extends EdgeCartEnvBindings {}
}
interface Env extends EdgeCartEnvBindings {}

