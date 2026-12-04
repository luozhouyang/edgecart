import { CommerceError } from "./errors";
import { normalizeMetadata } from "./metadata";
import type { Metadata, MetadataValue } from "@edgecart/contract";

export function requiredString<T extends object, K extends keyof T & string>(
  object: T,
  field: K,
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

export function optionalString<T extends object, K extends keyof T & string>(
  object: T,
  field: K,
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

export function optionalBoolean<T extends object, K extends keyof T & string>(
  object: T,
  field: K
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

export function optionalNumber<T extends object, K extends keyof T & string>(
  object: T,
  field: K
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

export function optionalEnum<
  T extends object,
  K extends keyof T & string,
  V extends string,
>(
  object: T,
  field: K,
  values: readonly V[]
): V | undefined {
  const value = object[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string" || !values.includes(value as V)) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be one of: ${values.join(", ")}`
    );
  }
  return value as V;
}

export function optionalMetadata<T extends object, K extends keyof T & string>(
  object: T,
  field: K
): Metadata | undefined {
  const value = object[field];
  if (value === undefined) {
    return undefined;
  }
  try {
    return normalizeMetadata(value as MetadataValue) ?? undefined;
  } catch {
    throw new CommerceError("invalid_data", `${field} must be an object`);
  }
}

export function optionalStringArray<
  T extends object,
  K extends keyof T & string,
>(object: T, field: K): string[] | undefined {
  const value = object[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (
    !Array.isArray(value) ||
    !value.every((item): item is string => typeof item === "string")
  ) {
    throw new CommerceError("invalid_data", `${field} must be an array of strings`);
  }
  return value.map((item) => item.trim()).filter(Boolean);
}
