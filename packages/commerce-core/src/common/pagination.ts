import { CommerceError } from "./errors";

export interface SortOrder {
  field: string;
  direction: "asc" | "desc";
}

export interface ListParams {
  limit: number;
  offset: number;
  order?: SortOrder;
  q?: string;
}

export interface ListQueryOptions {
  defaultLimit?: number;
  maxLimit?: number;
  allowedOrder?: readonly string[];
  defaultOrder?: SortOrder;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export function parseListParams(
  query: Record<string, string | undefined>,
  options: ListQueryOptions = {}
): ListParams {
  const defaultLimit = options.defaultLimit ?? DEFAULT_LIMIT;
  const maxLimit = options.maxLimit ?? MAX_LIMIT;

  const limit = parseInteger(query.limit, defaultLimit, "limit");
  const offset = parseInteger(query.offset, 0, "offset");

  if (limit <= 0 || limit > maxLimit) {
    throw new CommerceError(
      "invalid_data",
      `limit must be between 1 and ${maxLimit}`
    );
  }
  if (offset < 0) {
    throw new CommerceError("invalid_data", "offset must be >= 0");
  }

  const order = parseOrder(query.order, options.allowedOrder, options.defaultOrder);
  const q = query.q?.trim() || undefined;

  return {
    limit,
    offset,
    ...(order ? { order } : {}),
    ...(q ? { q } : {}),
  };
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  field: string
): number {
  if (value === undefined || value === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) {
    throw new CommerceError("invalid_data", `${field} must be an integer`);
  }
  return parsed;
}

function parseOrder(
  value: string | undefined,
  allowed: readonly string[] | undefined,
  fallback: SortOrder | undefined
): SortOrder | undefined {
  if (!value) {
    return fallback;
  }

  const direction: "asc" | "desc" = value.startsWith("-") ? "desc" : "asc";
  const field = value.startsWith("-") ? value.slice(1) : value;

  if (allowed && !allowed.includes(field)) {
    throw new CommerceError("invalid_data", `Order field ${field} is not valid`);
  }

  return { field, direction };
}

export function listResponse<
  T,
  K extends string,
>(
  key: K,
  rows: T[],
  count: number,
  params: Pick<ListParams, "limit" | "offset">
): { [P in K]: T[] } & { count: number; offset: number; limit: number } {
  return {
    [key]: rows,
    count,
    offset: params.offset,
    limit: params.limit,
  } as { [P in K]: T[] } & { count: number; offset: number; limit: number };
}

export function entityResponse<K extends string, T>(
  key: K,
  entity: T
): { [P in K]: T } {
  return { [key]: entity } as { [P in K]: T };
}

export function deletedResponse(
  id: string,
  object: string
): { id: string; object: string; deleted: true } {
  return { id, object, deleted: true };
}
