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

/**
 * RPC surface of the `edgecart-plugins` kernel Worker. The binding is
 * optional so the app keeps running when the kernel is not deployed (plugin
 * admin routes then return a configuration error).
 */
interface PluginKernelBinding {
  listReleases(
    pluginId?: string
  ): Promise<import("@edgecart/commerce").PluginReleaseDTO[]>;
  getRelease(
    releaseId: string
  ): Promise<import("@edgecart/commerce").PluginReleaseDTO>;
  publishRelease(input: {
    manifest: unknown;
    bundleKey: string;
    bundleHash: string;
    signature?: string | null;
    publisherId?: string | null;
  }): Promise<import("@edgecart/commerce").PluginReleaseDTO>;
  listInstalls(
    storeId: string
  ): Promise<import("@edgecart/commerce").PluginInstallationDTO[]>;
  getInstall(
    storeId: string,
    installId: string
  ): Promise<import("@edgecart/commerce").PluginInstallationDTO>;
  install(input: {
    storeId: string;
    releaseId: string;
    grantedCapabilities: string[];
    trustHash: string;
    actorId?: string;
  }): Promise<import("@edgecart/commerce").PluginInstallationDTO>;
  setEnabled(
    storeId: string,
    installId: string,
    enabled: boolean,
    actorId?: string
  ): Promise<import("@edgecart/commerce").PluginInstallationDTO>;
  upgradeInstall(input: {
    storeId: string;
    installId: string;
    releaseId: string;
    trustHash: string;
    grantedCapabilities: string[];
    actorId?: string;
  }): Promise<import("@edgecart/commerce").PluginInstallationDTO>;
  updateSettings(
    storeId: string,
    installId: string,
    settings: unknown,
    actorId?: string
  ): Promise<import("@edgecart/commerce").PluginInstallationDTO>;
  uninstall(
    storeId: string,
    installId: string,
    actorId?: string
  ): Promise<import("@edgecart/commerce").PluginInstallationDTO>;
  listInvocations(
    storeId: string,
    installId: string,
    limit?: number
  ): Promise<import("@edgecart/commerce").PluginInvocationDTO[]>;
  invokeHook(input: {
    storeId: string;
    hook: string;
    payload: unknown;
    installId?: string;
    context: {
      requestId: string;
      locale?: string;
      currency?: string;
      actor?: { type: "admin" | "customer" | "system"; id?: string };
    };
    subject?: {
      customerId?: string;
      cartId?: string;
      orderId?: string;
    };
  }): Promise<unknown>;
  invokeAdminInteraction(input: {
    storeId: string;
    installId: string;
    actorId: string;
    requestId: string;
    interaction: import("@edgecart/plugin-blocks").AdminInteraction;
  }): Promise<import("@edgecart/plugin-blocks").AdminBlockResponse>;
}

declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    /** Product image uploads. Missing binding disables the upload routes. */
    UPLOADS?: R2Bucket;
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
    /** RPC service binding to apps/edgecart-plugins. */
    PLUGIN_KERNEL?: PluginKernelBinding;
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
    EDGECART_ADMIN_BASIC_RATELIMITER: RateLimit;
    EDGECART_ADMIN_STRICT_RATELIMITER: RateLimit;
  }
}

type Env = Cloudflare.Env;
type CloudflareEnv = Cloudflare.Env;
