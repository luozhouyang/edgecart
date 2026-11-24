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
  readonly status: number;

  constructor(
    public readonly type: CommerceErrorType,
    message: string,
    public readonly code?: string
  ) {
    super(message);
    this.name = "CommerceError";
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
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const code = (error as { code?: string }).code;
  const message = String((error as { message?: string }).message ?? "");

  // D1/SQLite: SQLITE_CONSTRAINT* / "UNIQUE constraint failed".
  return (
    code === "SQLITE_CONSTRAINT" ||
    code === "SQLITE_CONSTRAINT_UNIQUE" ||
    /UNIQUE constraint failed/i.test(message) ||
    /SQLITE_CONSTRAINT/i.test(message)
  );
}
