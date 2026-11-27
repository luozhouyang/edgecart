/// <reference types="@cloudflare/workers-types" />

/**
 * Body published by the outbox drain. It is the serialized `OutboxEventDTO`;
 * consumers only rely on the routing fields required by the queue handler.
 */
interface OutboxQueueMessage {
  id: string;
  store_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: Record<string, unknown>;
}

declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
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
    // Queue producer used by the manual outbox drain endpoint.
    OUTBOX_QUEUE?: Queue<OutboxQueueMessage>;
    EDGECART_ADMIN_BASIC_RATELIMITER: RateLimit;
    EDGECART_ADMIN_STRICT_RATELIMITER: RateLimit;
  }
}

type Env = Cloudflare.Env;
type CloudflareEnv = Cloudflare.Env;
