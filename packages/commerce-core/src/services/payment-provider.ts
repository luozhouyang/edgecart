import type { ProviderData, PaymentWebhookData, Metadata } from "@edgecart/contract";
/**
 * Payment provider boundary.
 *
 * Commerce services own the database state machine; providers own the
 * external money movement. Providers must be idempotent for the supplied
 * idempotency keys so a retried service call never moves funds twice.
 */
export interface PaymentSessionProviderContext {
  storeId: string;
  collectionId: string;
  sessionId: string;
  amount: number;
  currencyCode: string;
  metadata: Metadata | null;
}

export interface PaymentSessionProviderResult {
  data: ProviderData;
  status?: "pending_authorization" | "requires_more";
}

export interface PaymentAuthorizationProviderContext {
  storeId: string;
  collectionId: string;
  sessionId: string;
  amount: number;
  currencyCode: string;
  sessionData: ProviderData | null;
}

export interface PaymentAuthorizationProviderResult {
  status: "authorized" | "captured" | "requires_action" | "failed";
  data?: ProviderData;
  /**
   * Provider reference for the money movement. Required when `captured` is
   * true so the service can store the capture reference.
   */
  captureReference?: string | null;
  /**
   * Amount actually captured when the provider reports one. A provider-side
   * partial capture would otherwise be booked at the full session amount and
   * later refunds could exceed the captured money.
   */
  capturedAmount?: number | null;
}

export interface PaymentCaptureProviderContext {
  storeId: string;
  collectionId: string;
  paymentId: string;
  captureId: string;
  amount: number;
  currencyCode: string;
  paymentData: ProviderData | null;
  idempotencyKey: string;
}

export interface PaymentRefundProviderContext {
  storeId: string;
  collectionId: string;
  paymentId: string;
  refundId: string;
  amount: number;
  currencyCode: string;
  paymentData: ProviderData | null;
  idempotencyKey: string;
  metadata: Metadata | null;
}

export interface PaymentCancelProviderContext {
  storeId: string;
  collectionId: string;
  paymentId: string | null;
  sessionId: string | null;
  data: ProviderData | null;
  /**
   * Stable key for provider-side idempotency. Retries and lease reclaims of
   * the same cancellation attempt send the same key so providers that
   * support idempotency can deduplicate the void request.
   */
  idempotencyKey?: string;
  /**
   * Optional non-sensitive context for provider logs or audit trails.
   */
  metadata?: Metadata | null;
}

export interface PaymentProviderOperationResult {
  reference: string;
  data?: ProviderData;
}

export interface PaymentWebhookVerificationInput {
  rawBody: string;
  headers: Headers;
}

export interface PaymentWebhookEvent {
  id: string;
  type: string;
  data: PaymentWebhookData;
  raw: Metadata;
}

export interface PaymentProvider {
  readonly id: string;
  /**
   * External providers move money outside D1, so the service calls them
   * before writing the capture/refund row. Local providers are written in
   * the same atomic batch as the counters.
   */
  readonly external: boolean;
  /**
   * Stripe captures a PaymentIntent exactly once; other providers may allow
   * cumulative partial captures.
   */
  readonly supportsMultipleCaptures: boolean;
  createSession?(
    context: PaymentSessionProviderContext
  ): Promise<PaymentSessionProviderResult>;
  authorizeSession(
    context: PaymentAuthorizationProviderContext
  ): Promise<PaymentAuthorizationProviderResult>;
  capture(
    context: PaymentCaptureProviderContext
  ): Promise<PaymentProviderOperationResult>;
  refund(
    context: PaymentRefundProviderContext
  ): Promise<PaymentProviderOperationResult>;
  /**
   * Voids an uncaptured authorization, for example when an order is canceled.
   * Called before the local cancellation batch; implementations must be
   * idempotent for an already-canceled intent and should honor the optional
   * `idempotencyKey` when the provider supports idempotency keys.
   */
  cancelAuthorization?(
    context: PaymentCancelProviderContext
  ): Promise<void>;
  verifyWebhook?(
    input: PaymentWebhookVerificationInput
  ): Promise<PaymentWebhookEvent>;
}

/**
 * Local provider used when no external adapter is configured. The service
 * writes capture/refund rows and counters in one D1 batch.
 */
export const manualPaymentProvider: PaymentProvider = {
  id: "manual",
  external: false,
  supportsMultipleCaptures: true,
  async createSession() {
    return { data: { provider: "manual" } };
  },
  async authorizeSession() {
    return { status: "authorized" };
  },
  async capture(context) {
    return { reference: context.captureId };
  },
  async refund(context) {
    return { reference: context.refundId };
  },
  async cancelAuthorization() {
    // The manual provider has no external authorization to void; ignore any
    // idempotency/metadata context safely.
    return;
  },
};

export type PaymentProviderResolver = (
  providerId: string
) => PaymentProvider | undefined;

export interface PaymentProviderOptions {
  /**
   * Resolves an adapter for non-manual providers. The app layer injects this
   * so the commerce package stays free of provider SDKs and secrets.
   */
  resolveProvider?: PaymentProviderResolver;
}
