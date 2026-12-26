export interface ApiErrorBody {
  type?: string;
  message?: string;
  code?: string;
}

export class AdminApiError extends Error {
  readonly status: number;
  readonly type: string;
  readonly code: string | undefined;

  constructor(status: number, body: ApiErrorBody | null) {
    super(body?.message || `Request failed with status ${status}`);
    this.name = "AdminApiError";
    this.status = status;
    this.type = body?.type ?? "unknown_error";
    this.code = body?.code;
  }
}

async function toApiError(response: Response): Promise<AdminApiError> {
  let body: ApiErrorBody | null = null;
  try {
    body = (await response.json()) as ApiErrorBody;
  } catch {
    body = null;
  }
  return new AdminApiError(response.status, body);
}

export type AdminHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface AdminRequestOptions<TBody = object> {
  method?: AdminHttpMethod;
  body?: TBody;
  /**
   * Sends a raw body (for example a binary upload) instead of JSON-encoding
   * `body`. The caller must set the matching `Content-Type` header.
   */
  rawBody?: BodyInit | null;
  /**
   * HTTP error statuses returned to the caller as parsed JSON instead of
   * throwing `AdminApiError`, for endpoints that carry validation reports.
   */
  allowStatuses?: readonly number[];
  idempotencyKey?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  credentials?: RequestCredentials;
}

export interface AdminApiClientOptions {
  /** Omitted for session-only endpoints such as store bootstrap. */
  storeId?: string;
  /** Defaults to `/api`; pass an absolute origin/api base for non-browser use. */
  apiBaseUrl?: string;
  fetch?: typeof fetch;
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>);
  credentials?: RequestCredentials;
  timeoutMs?: number;
}

export type AdminRequest = <T, TBody = object>(
  path: string,
  options?: AdminRequestOptions<TBody>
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
  value: AdminApiClientOptions["headers"]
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
  value: string | AdminApiClientOptions
): value is AdminApiClientOptions {
  return typeof value !== "string";
}

/**
 * Admin API client. The store is selected via `x-store-id`; the user identity
 * rides on the Better Auth session cookie. Mutations can carry an
 * `Idempotency-Key` the server persists per store + route.
 *
 * Both `createAdminRequest(storeId)` (existing app call sites) and
 * `createAdminRequest({ storeId, apiBaseUrl, fetch })` are supported.
 */
export function createAdminRequest(
  storeIdOrOptions: string | AdminApiClientOptions
): AdminRequest {
  const options: AdminApiClientOptions = isOptions(storeIdOrOptions)
    ? storeIdOrOptions
    : { storeId: storeIdOrOptions };
  const apiBaseUrl = normalizeBaseUrl(options.apiBaseUrl);
  const fetchImpl = options.fetch ?? fetch;
  const credentials = options.credentials;

  return async function request<T, TBody = object>(
    path: string,
    requestOptions: AdminRequestOptions<TBody> = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(await resolveHeaders(options.headers)),
      ...(requestOptions.headers ?? {}),
    };
    if (options.storeId) {
      headers["x-store-id"] = options.storeId;
    }

    const hasRawBody = requestOptions.rawBody !== undefined;
    const method =
      requestOptions.method ??
      (requestOptions.body === undefined && !hasRawBody ? "GET" : "POST");
    if (!hasRawBody && requestOptions.body !== undefined) {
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
        credentials: requestOptions.credentials ?? credentials,
        body: hasRawBody
          ? requestOptions.rawBody ?? undefined
          : requestOptions.body === undefined
            ? undefined
            : JSON.stringify(requestOptions.body),
        signal: abort.signal,
      });

      if (
        !response.ok &&
        !(requestOptions.allowStatuses?.includes(response.status) ?? false)
      ) {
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

export function adminErrorMessage<T>(error: T): string {
  if (error instanceof AdminApiError) {
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Something went wrong. Please try again.";
}

export interface UploadedImage {
  key: string;
  url: string;
  contentType: string;
  size: number;
}

/**
 * Uploads a product image as a raw binary body. The endpoint validates the
 * content type and magic bytes, and caps the file at 5 MiB.
 */
export async function uploadAdminImage(
  storeIdOrOptions: string | AdminApiClientOptions,
  file: File
): Promise<UploadedImage> {
  const options: AdminApiClientOptions = isOptions(storeIdOrOptions)
    ? storeIdOrOptions
    : { storeId: storeIdOrOptions };
  const apiBaseUrl = normalizeBaseUrl(options.apiBaseUrl);
  const fetchImpl = options.fetch ?? fetch;
  const abort = createAbort(options.timeoutMs, undefined);
  try {
    const response = await fetchImpl(joinUrl(apiBaseUrl, "uploads"), {
      method: "POST",
      headers: {
        ...(await resolveHeaders(options.headers)),
        ...(options.storeId ? { "x-store-id": options.storeId } : {}),
        "Content-Type": file.type,
      },
      credentials: options.credentials,
      body: file,
      signal: abort.signal,
    });
    if (!response.ok) {
      throw await toApiError(response);
    }
    const body = (await response.json()) as { upload: UploadedImage };
    return body.upload;
  } finally {
    abort.cleanup();
  }
}
