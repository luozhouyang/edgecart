import type {
  PaymentCollectionDTO,
  PaymentSessionDTO,
  StorefrontConfig,
} from "@edgecart/contract";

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

export interface StorefrontApiClientOptions {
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

export interface StorefrontRequestOptions<TBody = object> {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: TBody;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
}

export type StorefrontRequest = <T, TBody = object>(
  path: string,
  options?: StorefrontRequestOptions<TBody>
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
  value: StorefrontApiClientOptions["headers"]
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

function isOptions(
  value: string | null | undefined | StorefrontApiClientOptions
): value is StorefrontApiClientOptions {
  return typeof value === "object" && value !== null;
}

export async function fetchStorefrontConfig(
  handle?: string,
  options: StorefrontApiClientOptions = {}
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
 * Authenticated storefront request. Every request carries the publishable API
 * key; the browser never sees a secret key.
 *
 * Both `createStorefrontRequest(publishableKey, options)` and
 * `createStorefrontRequest({ publishableKey, ...options })` are supported.
 */
export function createStorefrontRequest(
  publishableKeyOrOptions:
    | string
    | null
    | undefined
    | StorefrontApiClientOptions,
  options: StorefrontApiClientOptions = {}
): StorefrontRequest {
  const clientOptions: StorefrontApiClientOptions = isOptions(
    publishableKeyOrOptions
  )
    ? publishableKeyOrOptions
    : { ...options, publishableKey: publishableKeyOrOptions };
  const apiBaseUrl = normalizeBaseUrl(clientOptions.apiBaseUrl);
  const fetchImpl = clientOptions.fetch ?? fetch;
  const key = clientOptions.publishableKey?.trim() ?? "";

  return async function request<T, TBody = object>(
    path: string,
    requestOptions: StorefrontRequestOptions<TBody> = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(await resolveHeaders(clientOptions.headers)),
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

    const abort = createAbort(clientOptions.timeoutMs, requestOptions.signal);
    try {
      const response = await fetchImpl(joinUrl(apiBaseUrl, path), {
        method,
        headers,
        credentials: requestOptions.credentials ?? clientOptions.credentials,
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
      session.providerId === "stripe" &&
      ["pending", "pending_authorization", "requires_more"].includes(
        session.status
      ) &&
      typeof session.data.client_secret === "string"
  );
  return active.length > 0 ? active[active.length - 1] : null;
}
