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
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
    GOOGLE_CLIENT_ID?: string;
    GOOGLE_CLIENT_SECRET?: string;
    SMTP_HOST: string;
    SMTP_PORT: string;
    SMTP_USER: string;
    SMTP_PASS: string;
    SMTP_SECURE: string;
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
