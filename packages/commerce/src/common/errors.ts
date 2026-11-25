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

const CONSTRAINT_MESSAGES: {
  pattern: RegExp;
  type: CommerceErrorType;
  message: string;
}[] = [
  {
    pattern: /insufficient_stock/i,
    type: "conflict",
    message: "Insufficient inventory to complete this operation",
  },
  {
    pattern: /quantity_exceeded/i,
    type: "conflict",
    message: "Quantity exceeds the remaining ordered quantity",
  },
  {
    pattern: /payment_amount_exceeded/i,
    type: "conflict",
    message: "Payment amount exceeds the collection or payment balance",
  },
  {
    pattern: /promotion_usage_limit/i,
    type: "conflict",
    message: "Promotion usage limit or campaign budget has been reached",
  },
  {
    pattern: /invalid_fulfillment_state/i,
    type: "conflict",
    message: "Fulfillment state transition is not allowed",
  },
  {
    pattern: /invalid_return_state/i,
    type: "conflict",
    message: "Return state transition is not allowed",
  },
  {
    pattern: /invalid_order_state/i,
    type: "conflict",
    message: "Order state transition is not allowed",
  },
];

/**
 * Maps SQLite trigger/D1 constraint failures that are part of the commerce
 * invariants to API-facing errors. Returns null for unrelated errors so the
 * caller can fall back to generic error handling.
 */
export function constraintError(error: unknown): CommerceError | null {
  let current: unknown = error;

  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) {
      break;
    }

    const message = String(
      (current as { message?: unknown }).message ?? ""
    );

    for (const entry of CONSTRAINT_MESSAGES) {
      if (entry.pattern.test(message)) {
        return new CommerceError(entry.type, entry.message);
      }
    }

    current = (current as { cause?: unknown }).cause;
  }

  if (isUniqueViolation(error)) {
    return new CommerceError("conflict", "A concurrent write conflicted with this request");
  }

  return null;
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

    current = (current as { cause?: unknown }).cause;
  }

  return false;
}
