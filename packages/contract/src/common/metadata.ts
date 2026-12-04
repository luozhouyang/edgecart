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
