/// <reference types="@cloudflare/workers-types" />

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
    EDGECART_ADMIN_BASIC_RATELIMITER: RateLimit;
    EDGECART_ADMIN_STRICT_RATELIMITER: RateLimit;
  }
}

type Env = Cloudflare.Env;
type CloudflareEnv = Cloudflare.Env;
