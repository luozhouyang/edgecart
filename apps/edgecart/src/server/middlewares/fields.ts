import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createMiddleware } from "hono/factory";
import type { JSONValue } from "hono/utils/types";

interface FieldSpec {
  includeAll: boolean;
  includes: Set<string>;
  excludes: Set<string>;
  wildcard: Set<string>;
  nested: Map<string, FieldSpec>;
}

function emptySpec(): FieldSpec {
  return {
    includeAll: false,
    includes: new Set(),
    excludes: new Set(),
    wildcard: new Set(),
    nested: new Map(),
  };
}

/**
 * Medusa-style `fields` selection:
 *   fields=id,title,variants.prices
 *   fields=id,*variants
 *   fields=-metadata
 * Unknown fields are dropped silently; dotted paths keep only the nested
 * selection; `*relation` keeps that relation untouched.
 */
function parseFields(fields: string): FieldSpec {
  const root = emptySpec();

  for (const raw of fields.split(",")) {
    const token = raw.trim();
    if (!token) {
      continue;
    }
    if (token === "*") {
      root.includeAll = true;
      continue;
    }
    if (token.startsWith("-")) {
      root.excludes.add(token.slice(1));
      continue;
    }
    if (token.startsWith("*")) {
      root.wildcard.add(token.slice(1));
      continue;
    }

    const path = token.startsWith("+") ? token.slice(1) : token;
    const parts = path.split(".").filter(Boolean);
    if (parts.length === 0) {
      continue;
    }

    let spec = root;
    for (const [index, part] of parts.entries()) {
      spec.includes.add(part);
      if (index === parts.length - 1) {
        break;
      }
      const child = spec.nested.get(part) ?? emptySpec();
      spec.nested.set(part, child);
      spec = child;
    }
  }

  return root;
}

function isJsonRecord(
  value: JSONValue
): value is Record<string, JSONValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function projectValue(value: JSONValue, spec: FieldSpec): JSONValue {
  if (Array.isArray(value)) {
    return value.map((entry) => projectValue(entry, spec));
  }
  if (!isJsonRecord(value)) {
    return value;
  }

  const source = value;
  const result: Record<string, JSONValue> = {};

  for (const key of Object.keys(source)) {
    if (spec.excludes.has(key)) {
      continue;
    }
    const wildcard = spec.wildcard.has(key);
    const child = spec.nested.get(key);
    if (
      !spec.includeAll &&
      spec.includes.size > 0 &&
      !spec.includes.has(key) &&
      !wildcard &&
      !child
    ) {
      continue;
    }

    if (wildcard) {
      result[key] = source[key];
    } else if (child) {
      result[key] = projectValue(source[key], child);
    } else {
      result[key] = source[key];
    }
  }

  return result;
}

function projectResponse(data: JSONValue, spec: FieldSpec): JSONValue {
  if (Array.isArray(data)) {
    return data.map((entry) => projectValue(entry, spec));
  }
  if (!isJsonRecord(data)) {
    return data;
  }

  const source = data;
  const result: Record<string, JSONValue> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === "count" || key === "offset" || key === "limit") {
      result[key] = value;
    } else {
      result[key] = projectValue(value, spec);
    }
  }
  return result;
}

export const fieldSelection = createMiddleware<HonoRuntimeContext>(
  async (c, next) => {
    const fields = c.req.query("fields");
    await next();

    if (!fields || c.req.method !== "GET") {
      return;
    }

    const response = c.res;
    if (
      response.status < 200 ||
      response.status >= 300 ||
      !response.headers.get("content-type")?.includes("application/json")
    ) {
      return;
    }

    const data: JSONValue = await response.json();
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    c.res = new Response(
      JSON.stringify(projectResponse(data, parseFields(fields))),
      {
        status: response.status,
        headers,
      }
    );
  }
);
