export type CommerceErrorType =
  | "invalid_data"
  | "not_found"
  | "unauthorized"
  | "not_allowed"
  | "conflict"
  | "duplicate_error"
  | "payment_authorization_error"
  | "database_error"
  | "unknown_error"
  | "unexpected_state"
  | "invalid_argument";

export const ERROR_STATUS: Record<CommerceErrorType, number> = {
  invalid_data: 400,
  not_found: 404,
  unauthorized: 401,
  not_allowed: 400,
  conflict: 409,
  duplicate_error: 422,
  payment_authorization_error: 422,
  database_error: 500,
  unknown_error: 500,
  unexpected_state: 500,
  invalid_argument: 500,
};

const DEFAULT_CODE: Partial<Record<CommerceErrorType, string>> = {
  duplicate_error: "invalid_request_error",
  database_error: "api_error",
  conflict: "invalid_state_error",
};

export class CommerceError extends Error {
  readonly type: CommerceErrorType;
  readonly code?: string;
  readonly status: number;

  constructor(type: CommerceErrorType, message: string, code?: string) {
    super(message);
    this.name = "CommerceError";
    this.type = type;
    this.code = code;
    this.status = ERROR_STATUS[type];
  }
}

export interface CommerceErrorBody {
  type: CommerceErrorType;
  message: string;
  code?: string;
}

export function errorBody(
  type: CommerceErrorType,
  message: string,
  code?: string
): CommerceErrorBody {
  const resolvedCode = code ?? DEFAULT_CODE[type];
  return {
    type,
    message,
    ...(resolvedCode ? { code: resolvedCode } : {}),
  };
}

export function isCommerceError(error: unknown): error is CommerceError {
  return error instanceof CommerceError;
}

export function isUniqueViolation(error: unknown): boolean {
  // D1 wraps driver failures in `D1_ERROR` and nests the SQLite error under
  // `cause`, so walk the chain instead of only inspecting the top level.
  let current: unknown = error;

  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) {
      return false;
    }

    const code = (current as { code?: unknown }).code;
    const message = String(
      (current as { message?: unknown }).message ?? ""
    );

    if (typeof code === "string" && /SQLITE_CONSTRAINT/.test(code)) {
      return true;
    }
    if (/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(message)) {
      return true;
    }

    current = (current as { cause?: unknown }).cause;
  }

  return false;
}
