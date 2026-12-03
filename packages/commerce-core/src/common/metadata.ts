export type MetadataScalar = string | number | boolean | null;

/**
 * Medusa-compatible metadata values: JSON-shaped, nested objects and arrays
 * are allowed, and an empty string deletes a key during a merge.
 */
export type MetadataValue =
  | MetadataScalar
  | Metadata
  | MetadataValue[];

export interface Metadata {
  [key: string]: MetadataValue;
}

/**
 * Medusa-compatible metadata semantics:
 * - top-level shallow merge
 * - an empty string deletes the key
 * - nested objects are replaced, not deep-merged
 */
export function mergeMetadata(
  current: Metadata | null | undefined,
  patch: Metadata | null | undefined
): Metadata {
  const result: Metadata = { ...(current ?? {}) };

  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === "") {
      delete result[key];
      continue;
    }
    result[key] = value;
  }

  return result;
}

function isMetadata(value: MetadataValue): value is Metadata {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeMetadata(
  value: MetadataValue | undefined
): Metadata | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (!isMetadata(value)) {
    throw new TypeError("metadata must be an object");
  }
  return value;
}
