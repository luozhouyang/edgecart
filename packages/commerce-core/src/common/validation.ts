import { CommerceError } from "./errors";
import { normalizeMetadata, type Metadata } from "./metadata";

export function expectObject(value: unknown, field = "body"): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CommerceError("invalid_data", `${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function requiredString(
  object: Record<string, unknown>,
  field: string,
  options: { maxLength?: number } = {}
): string {
  const value = object[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw new CommerceError("invalid_data", `${field} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (options.maxLength && trimmed.length > options.maxLength) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be at most ${options.maxLength} characters`
    );
  }
  return trimmed;
}

export function optionalString(
  object: Record<string, unknown>,
  field: string,
  options: { maxLength?: number } = {}
): string | undefined {
  const value = object[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new CommerceError("invalid_data", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (options.maxLength && trimmed.length > options.maxLength) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be at most ${options.maxLength} characters`
    );
  }
  return trimmed;
}

export function optionalBoolean(
  object: Record<string, unknown>,
  field: string
): boolean | undefined {
  const value = object[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new CommerceError("invalid_data", `${field} must be a boolean`);
  }
  return value;
}

export function optionalNumber(
  object: Record<string, unknown>,
  field: string
): number | undefined {
  const value = object[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new CommerceError("invalid_data", `${field} must be a finite number`);
  }
  return value;
}

export function optionalEnum<T extends string>(
  object: Record<string, unknown>,
  field: string,
  values: readonly T[]
): T | undefined {
  const value = object[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || !values.includes(value as T)) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be one of: ${values.join(", ")}`
    );
  }
  return value as T;
}

export function optionalMetadata(
  object: Record<string, unknown>,
  field = "metadata"
): Metadata | undefined {
  const value = object[field];
  if (value === undefined) {
    return undefined;
  }
  try {
    return normalizeMetadata(value) ?? undefined;
  } catch {
    throw new CommerceError("invalid_data", `${field} must be an object`);
  }
}

export function optionalStringArray(
  object: Record<string, unknown>,
  field: string
): string[] | undefined {
  const value = object[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new CommerceError("invalid_data", `${field} must be an array of strings`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}
