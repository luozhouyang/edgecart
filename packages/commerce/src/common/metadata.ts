export type Metadata = Record<string, unknown>;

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

export function normalizeMetadata(value: unknown): Metadata | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("metadata must be an object");
  }
  return value as Metadata;
}
