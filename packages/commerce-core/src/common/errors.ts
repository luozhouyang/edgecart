interface CaughtRecord {
  name?: string;
  type?: string;
  message?: string;
  code?: string;
  cause?: CaughtRecord | string | number | boolean | null | undefined;
}

export type CommerceErrorType =
  | "invalid_data"
  | "not_found"
  | "unauthorized"
  | "not_allowed"
  | "conflict"
  | "duplicate_error"
  | "payment_authorization_error"
  | "upstream_error"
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
  upstream_error: 502,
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

/**
 * Narrows any thrown value to the enumerable fields used for error
 * normalization. `catch` bindings are untyped at compile time, so callers can
 * pass them here without an assertion.
 */
function caughtRecord<T>(value: T): CaughtRecord | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  return value as CaughtRecord;
}

export function isCommerceError<T>(error: T): error is T & CommerceError {
  return error instanceof CommerceError;
}

/**
 * Normalizes a CommerceError across the Workers RPC boundary. Service-binding
 * calls reconstruct errors and drop the prototype, so `instanceof` fails even
 * though the enumerable `name`/`type`/`code`/`message` fields survive.
 */
export function commerceErrorLike<T>(error: T): CommerceError | null {
  if (error instanceof CommerceError) {
    return error;
  }
  const candidate = caughtRecord(error);
  if (!candidate) {
    return null;
  }
  if (
    candidate.name !== "CommerceError" ||
    typeof candidate.type !== "string" ||
    !Object.prototype.hasOwnProperty.call(ERROR_STATUS, candidate.type)
  ) {
    return null;
  }
  return new CommerceError(
    candidate.type as CommerceErrorType,
    typeof candidate.message === "string" && candidate.message.length > 0
      ? candidate.message
      : "Internal Server Error",
    typeof candidate.code === "string" ? candidate.code : undefined
  );
}

const CONSTRAINT_MESSAGES: {
  needle: string;
  type: CommerceErrorType;
  message: string;
}[] = [
  {
    needle: "insufficient_stock",
    type: "conflict",
    message: "Insufficient inventory to complete this operation",
  },
  {
    needle: "quantity_exceeded",
    type: "conflict",
    message: "Quantity exceeds the remaining ordered quantity",
  },
  {
    needle: "payment_amount_exceeded",
    type: "conflict",
    message: "Payment amount exceeds the collection or payment balance",
  },
  {
    needle: "promotion_usage_limit",
    type: "conflict",
    message: "Promotion usage limit or campaign budget has been reached",
  },
  {
    needle: "invalid_fulfillment_state",
    type: "conflict",
    message: "Fulfillment state transition is not allowed",
  },
  {
    needle: "invalid_return_state",
    type: "conflict",
    message: "Return state transition is not allowed",
  },
  {
    needle: "invalid_order_state",
    type: "conflict",
    message: "Order state transition is not allowed",
  },
];

/**
 * Walks a D1 error chain looking for a specific SQLite trigger/constraint
 * message (for example `insufficient_stock`). Services use this to translate
 * or deliberately ignore database invariants they know about.
 */
export function errorMatchesConstraint<T>(
  error: T,
  message: string
): boolean {
  let current = caughtRecord(error);

  for (let depth = 0; depth < 5; depth += 1) {
    if (!current) {
      return false;
    }

    const text = String(current.message ?? "");
    if (text.includes(message)) {
      return true;
    }

    current = caughtRecord(current.cause);
  }

  return false;
}

/**
 * Maps SQLite trigger/D1 constraint failures that are part of the commerce
 * invariants to API-facing errors. Returns null for unrelated errors so the
 * caller can fall back to generic error handling.
 */
export function constraintError<T>(error: T): CommerceError | null {
  for (const entry of CONSTRAINT_MESSAGES) {
    if (errorMatchesConstraint(error, entry.needle)) {
      return new CommerceError(entry.type, entry.message);
    }
  }

  if (isUniqueViolation(error)) {
    return new CommerceError("conflict", "A concurrent write conflicted with this request");
  }

  return null;
}

export function isUniqueViolation<T>(error: T): boolean {
  // D1 wraps driver failures in `D1_ERROR` and nests the SQLite error under
  // `cause`, so walk the chain instead of only inspecting the top level.
  let current = caughtRecord(error);

  for (let depth = 0; depth < 5; depth += 1) {
    if (!current) {
      return false;
    }

    const code = current.code;
    const message = String(current.message ?? "");

    // Trigger aborts also report SQLITE_CONSTRAINT; only unique/primary-key
    // constraint failures are safe to treat as a concurrent duplicate.
    if (
      typeof code === "string" &&
      /SQLITE_CONSTRAINT_(UNIQUE|PRIMARYKEY)/.test(code)
    ) {
      return true;
    }
    if (/UNIQUE constraint failed/i.test(message)) {
      return true;
    }

    current = caughtRecord(current.cause);
  }

  return false;
}
