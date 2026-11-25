/**
 * D1 allows at most 100 bound parameters per SQL query. Batch helpers that
 * expand an ID list with `inArray` must keep each query below that limit,
 * including any additional conditions in the same statement.
 */
export const MAX_IN_ARRAY_SIZE = 80;

export function chunk<T>(items: readonly T[], size = MAX_IN_ARRAY_SIZE): T[][] {
  if (size <= 0) {
    throw new RangeError("chunk size must be greater than zero");
  }

  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

/**
 * Runs `load` once per chunk and concatenates the results. Empty input never
 * executes the query, which is important for optional relation loaders.
 */
export async function inChunks<T, R>(
  items: readonly T[],
  load: (part: T[]) => Promise<R[]>,
  size = MAX_IN_ARRAY_SIZE
): Promise<R[]> {
  const results: R[] = [];
  for (const part of chunk(items, size)) {
    results.push(...(await load(part)));
  }
  return results;
}
