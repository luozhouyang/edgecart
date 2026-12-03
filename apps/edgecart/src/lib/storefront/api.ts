import type {
  CartDTO,
  OrderDTO,
  PaymentCollectionDTO,
  PaymentSessionDTO,
  ProductDTO,
  RegionDTO,
  ShippingOptionDTO,
} from "@edgecart/commerce";

/**
 * Shape returned by the key-free `/api/storefront-config` bootstrap. The
 * publishable key here is the *storefront API key* (`pk_...`) that
 * authenticates reads and cart writes; it is unrelated to the Stripe
 * publishable key, which comes from `/api/store/payment-providers`.
 */
export interface StorefrontConfig {
  store: {
    id: string;
    name: string;
    handle: string;
    description: string | null;
    logo_url: string | null;
  };
  default_region: RegionDTO | null;
  /** Store currency used before any region exists. */
  default_currency_code: string | null;
  /** Locale codes configured for this store; empty disables the switcher. */
  supported_locales?: string[];
  publishable_key: string | null;
}

export interface StorefrontProviders {
  payment_providers: { id: string }[];
  publishable_key: string | null;
}

export interface StorefrontProductList {
  products: ProductDTO[];
  count: number;
  offset: number;
  limit: number;
}

export interface StorefrontOrderResponse {
  order: OrderDTO;
}

export interface StorefrontCartResponse {
  cart: CartDTO;
}

export interface StorefrontCollectionResponse {
  payment_collection: PaymentCollectionDTO;
}

export interface StorefrontShippingOptionsResponse {
  shipping_options: ShippingOptionDTO[];
}

interface ApiErrorBody {
  type?: string;
  message?: string;
  code?: string;
}

export class StorefrontApiError extends Error {
  readonly status: number;
  readonly type: string;
  readonly code: string | undefined;

  constructor(status: number, body: ApiErrorBody | null) {
    super(body?.message || `Request failed with status ${status}`);
    this.name = "StorefrontApiError";
    this.status = status;
    this.type = body?.type ?? "unknown_error";
    this.code = body?.code;
  }
}

async function toApiError(response: Response): Promise<StorefrontApiError> {
  let body: ApiErrorBody | null = null;
  try {
    body = (await response.json()) as ApiErrorBody;
  } catch {
    body = null;
  }
  return new StorefrontApiError(response.status, body);
}

export async function fetchStorefrontConfig(
  handle?: string
): Promise<StorefrontConfig> {
  const query = handle ? `?handle=${encodeURIComponent(handle)}` : "";
  const response = await fetch(`/api/storefront-config${query}`, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw await toApiError(response);
  }
  return (await response.json()) as StorefrontConfig;
}

export interface StorefrontRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}

export type StorefrontRequest = <T>(
  path: string,
  options?: StorefrontRequestOptions
) => Promise<T>;

/**
 * Authenticated storefront client. Every request carries the publishable API
 * key; the browser never sees a secret key.
 */
export function createStorefrontRequest(
  publishableKey: string
): StorefrontRequest {
  return async function request<T>(
    path: string,
    options: StorefrontRequestOptions = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "x-publishable-api-key": publishableKey,
      ...(options.headers ?? {}),
    };

    const method =
      options.method ?? (options.body === undefined ? "GET" : "POST");
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }

    const response = await fetch(`/api${path}`, {
      method,
      headers,
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });

    if (!response.ok) {
      throw await toApiError(response);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  };
}

/**
 * The active session is the newest Stripe session that can still be
 * confirmed. Sessions are returned oldest-first, so the last match wins.
 */
export function findActivePaymentSession(
  collection: PaymentCollectionDTO
): PaymentSessionDTO | null {
  const active = collection.sessions.filter(
    (session) =>
      session.provider_id === "stripe" &&
      ["pending", "pending_authorization", "requires_more"].includes(
        session.status
      ) &&
      typeof session.data.client_secret === "string"
  );
  return active.length > 0 ? active[active.length - 1] : null;
}
