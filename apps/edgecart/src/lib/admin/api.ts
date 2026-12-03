interface ApiErrorBody {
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

export interface AdminRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
}

export type AdminRequest = <T>(
  path: string,
  options?: AdminRequestOptions
) => Promise<T>;

/**
 * Admin API client: the store is selected via the `x-store-id` header and the
 * user identity rides on the Better Auth session cookie. Every mutation can
 * carry an idempotency key, which the server persists per store + route.
 */
export function createAdminRequest(storeId: string): AdminRequest {
  return async function request<T>(
    path: string,
    options: AdminRequestOptions = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "x-store-id": storeId,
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

export function adminErrorMessage(error: unknown): string {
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
  content_type: string;
  size: number;
}

/**
 * Uploads a product image as a raw binary body. The endpoint validates the
 * content type and magic bytes, and caps the file at 5 MiB.
 */
export async function uploadAdminImage(
  storeId: string,
  file: File
): Promise<UploadedImage> {
  const response = await fetch("/api/uploads", {
    method: "POST",
    headers: {
      "x-store-id": storeId,
      "Content-Type": file.type,
    },
    body: file,
  });
  if (!response.ok) {
    throw await toApiError(response);
  }
  const body = (await response.json()) as { upload: UploadedImage };
  return body.upload;
}
