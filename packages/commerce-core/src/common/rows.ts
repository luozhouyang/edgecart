/**
 * Applied row count for a Drizzle D1 mutation (`run`). Drizzle's D1 driver
 * returns the raw `D1Result`, whose `meta.changes` is the number of rows the
 * statement touched.
 */
export function appliedRowCount<T>(result: D1Result<T>): number {
  return result.meta.changes;
}
