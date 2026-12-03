import type {
  CartDTO,
  OrderDTO,
  PaymentCollectionDTO,
  PaymentSessionDTO,
  ProductDTO,
  RegionDTO,
  ShippingOptionDTO,
} from "@edgecart/commerce-core";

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

export interface StoreApiClientOptions {
  /** Publishable storefront key (`pk_...`); omitted for the config bootstrap. */
  publishableKey?: string | null;
  /** Defaults to `/api`; pass an absolute origin/api base for non-browser use. */
  apiBaseUrl?: string;
  fetch?: typeof fetch;
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>);
  credentials?: RequestCredentials;
  timeoutMs?: number;
}

export interface StorefrontRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
}

export type StorefrontRequest = <T>(
  path: string,
  options?: StorefrontRequestOptions
) => Promise<T>;

function normalizeBaseUrl(value: string | undefined): string {
  const base = (value ?? "/api").trim();
  if (base === "") return "/api";
  return base.replace(/\/+$/, "");
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/${path.replace(/^\/+/, "")}`;
}

async function resolveHeaders(
  value: StoreApiClientOptions["headers"]
): Promise<Record<string, string>> {
  if (typeof value === "function") return await value();
  return value ?? {};
}

function createAbort(
  timeoutMs: number | undefined,
  caller: AbortSignal | undefined
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (!timeoutMs && !caller) return { signal: undefined, cleanup: () => {} };
  const controller = new AbortController();
  const timer =
    timeoutMs && timeoutMs > 0
      ? setTimeout(() => controller.abort(new Error("Request timed out")), timeoutMs)
      : null;
  const onAbort = () => controller.abort(caller?.reason);
  if (caller) {
    if (caller.aborted) controller.abort(caller.reason);
    else caller.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer !== null) clearTimeout(timer);
      caller?.removeEventListener("abort", onAbort);
    },
  };
}

export async function fetchStorefrontConfig(
  handle?: string,
  options: StoreApiClientOptions = {}
): Promise<StorefrontConfig> {
  const apiBaseUrl = normalizeBaseUrl(options.apiBaseUrl);
  const fetchImpl = options.fetch ?? fetch;
  const query = handle ? `?handle=${encodeURIComponent(handle)}` : "";
  const abort = createAbort(options.timeoutMs, undefined);
  try {
    const response = await fetchImpl(
      `${joinUrl(apiBaseUrl, "storefront-config")}${query}`,
      {
        headers: {
          Accept: "application/json",
          ...(await resolveHeaders(options.headers)),
        },
        credentials: options.credentials,
        signal: abort.signal,
      }
    );
    if (!response.ok) {
      throw await toApiError(response);
    }
    return (await response.json()) as StorefrontConfig;
  } finally {
    abort.cleanup();
  }
}

/**
 * Authenticated storefront client. Every request carries the publishable API
 * key; the browser never sees a secret key.
 */
export function createStorefrontRequest(
  publishableKey: string | null | undefined,
  options: StoreApiClientOptions = {}
): StorefrontRequest {
  const apiBaseUrl = normalizeBaseUrl(options.apiBaseUrl);
  const fetchImpl = options.fetch ?? fetch;
  const key = publishableKey?.trim() ?? "";

  return async function request<T>(
    path: string,
    requestOptions: StorefrontRequestOptions = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(await resolveHeaders(options.headers)),
      ...(requestOptions.headers ?? {}),
    };
    if (key.length > 0) {
      headers["x-publishable-api-key"] = key;
    }

    const method =
      requestOptions.method ??
      (requestOptions.body === undefined ? "GET" : "POST");
    if (requestOptions.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (requestOptions.idempotencyKey) {
      headers["Idempotency-Key"] = requestOptions.idempotencyKey;
    }

    const abort = createAbort(options.timeoutMs, requestOptions.signal);
    try {
      const response = await fetchImpl(joinUrl(apiBaseUrl, path), {
        method,
        headers,
        credentials: requestOptions.credentials ?? options.credentials,
        body:
          requestOptions.body === undefined
            ? undefined
            : JSON.stringify(requestOptions.body),
        signal: abort.signal,
      });

      if (!response.ok) {
        throw await toApiError(response);
      }
      if (response.status === 204) {
        return undefined as T;
      }
      return (await response.json()) as T;
    } finally {
      abort.cleanup();
    }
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
