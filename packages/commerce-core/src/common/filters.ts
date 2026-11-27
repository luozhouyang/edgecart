import {
  eq,
  gt,
  gte,
  inArray,
  like,
  lt,
  lte,
  ne,
  notInArray,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { CommerceError } from "./errors";

export type FilterValueType = "string" | "number" | "date" | "boolean";

export interface FilterFieldConfig {
  column: SQLiteColumn;
  type?: FilterValueType;
}

const SUPPORTED_OPERATORS = new Set([
  "eq",
  "ne",
  "in",
  "nin",
  "gt",
  "gte",
  "lt",
  "lte",
  "like",
  "ilike",
]);

/**
 * Build SQL conditions from query-string filter operators:
 *   ?status=active
 *   ?status[]=active&status[]=draft
 *   ?created_at[$gte]=2026-01-01T00:00:00Z&created_at[$lt]=2026-02-01
 *   ?title[$like]=tee&handle[$in]=a,b
 *
 * `skip` excludes parameters already handled by a route (limit/order/q and
 * its typed named filters).
 */
export function buildFilterConditions(
  searchParams: URLSearchParams,
  config: Record<string, FilterFieldConfig>,
  skip: Set<string> = new Set()
): SQL[] {
  const conditions: SQL[] = [];

  for (const [field, fieldConfig] of Object.entries(config)) {
    if (skip.has(field)) {
      continue;
    }

    const plain: string[] = [];
    const list: string[] = [];
    const operators = new Map<string, string[]>();

    for (const [key, value] of searchParams.entries()) {
      if (key === field) {
        plain.push(value);
        continue;
      }
      if (key === `${field}[]`) {
        for (const part of value.split(",")) {
          if (part.trim()) {
            list.push(part.trim());
          }
        }
        continue;
      }
      const match = key.match(/^([^[]+)\[\$?(\w+)\]$/);
      if (match && match[1] === field) {
        const operator = match[2];
        if (!SUPPORTED_OPERATORS.has(operator)) {
          throw new CommerceError(
            "invalid_data",
            `Unsupported filter operator: ${operator}`
          );
        }
        const values = operators.get(operator) ?? [];
        values.push(value);
        operators.set(operator, values);
      }
    }

    if (plain.length === 1) {
      conditions.push(
        eq(
          fieldConfig.column,
          castValue(field, plain[0], fieldConfig.type)
        ) as SQL
      );
    } else if (plain.length > 1) {
      conditions.push(
        inArray(
          fieldConfig.column,
          plain.map((value) =>
            castValue(field, value, fieldConfig.type)
          ) as never
        ) as SQL
      );
    }

    if (list.length > 0) {
      conditions.push(
        inArray(
          fieldConfig.column,
          list.map((value) => castValue(field, value, fieldConfig.type)) as never
        ) as SQL
      );
    }

    for (const [operator, values] of operators) {
      conditions.push(
        buildOperatorCondition(field, operator, values, fieldConfig)
      );
    }
  }

  return conditions;
}

function buildOperatorCondition(
  field: string,
  operator: string,
  values: string[],
  config: FilterFieldConfig
): SQL {
  const first = values[0];

  switch (operator) {
    case "eq":
      return eq(
        config.column,
        castValue(field, first, config.type)
      ) as SQL;
    case "ne":
      return ne(
        config.column,
        castValue(field, first, config.type)
      ) as SQL;
    case "in": {
      const raw = values.flatMap((value) =>
        value.split(",").map((part) => part.trim()).filter(Boolean)
      );
      if (raw.length === 0) {
        throw new CommerceError(
          "invalid_data",
          `filter ${field}[$in] requires values`
        );
      }
      return inArray(
        config.column,
        raw.map((value) => castValue(field, value, config.type)) as never
      ) as SQL;
    }
    case "nin": {
      const raw = values.flatMap((value) =>
        value.split(",").map((part) => part.trim()).filter(Boolean)
      );
      if (raw.length === 0) {
        throw new CommerceError(
          "invalid_data",
          `filter ${field}[$nin] requires values`
        );
      }
      return notInArray(
        config.column,
        raw.map((value) => castValue(field, value, config.type)) as never
      ) as SQL;
    }
    case "gt":
      return gt(
        config.column,
        castValue(field, first, config.type)
      ) as SQL;
    case "gte":
      return gte(
        config.column,
        castValue(field, first, config.type)
      ) as SQL;
    case "lt":
      return lt(
        config.column,
        castValue(field, first, config.type)
      ) as SQL;
    case "lte":
      return lte(
        config.column,
        castValue(field, first, config.type)
      ) as SQL;
    case "like":
      return like(config.column, `%${first}%`) as SQL;
    case "ilike":
      return sql`lower(${config.column}) like ${`%${first.toLowerCase()}%`}`;
    default:
      throw new CommerceError(
        "invalid_data",
        `Unsupported filter operator: ${operator}`
      );
  }
}

function castValue(
  field: string,
  raw: string,
  type: FilterValueType = "string"
): string | number | boolean | Date {
  if (type === "number") {
    const value = Number(raw);
    if (!Number.isFinite(value)) {
      throw new CommerceError(
        "invalid_data",
        `${field} must be a number`
      );
    }
    return value;
  }

  if (type === "date") {
    const value = /^\d+$/.test(raw)
      ? new Date(Number(raw))
      : new Date(raw);
    if (Number.isNaN(value.getTime())) {
      throw new CommerceError(
        "invalid_data",
        `${field} must be an ISO date or epoch milliseconds`
      );
    }
    return value;
  }

  if (type === "boolean") {
    if (raw === "true") {
      return true;
    }
    if (raw === "false") {
      return false;
    }
    throw new CommerceError(
      "invalid_data",
      `${field} must be true or false`
    );
  }

  return raw;
}
