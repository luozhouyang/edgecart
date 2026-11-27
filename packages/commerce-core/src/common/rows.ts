/**
 * D1 result handling shared by the CAS-style delivery loops (outbox, webhook,
 * email). Drizzle's D1 driver returns the raw `D1Result`; test doubles expose
 * `changes` directly. Anything unrecognized counts as "not applied" so a row
 * that was not claimed is never delivered.
 */
export function appliedRowCount(result: unknown): number {
  if (typeof result !== "object" || result === null) {
    return 0;
  }

  const meta = (result as { meta?: { changes?: unknown } }).meta;
  if (typeof meta?.changes === "number") {
    return meta.changes;
  }

  const changes = (result as { changes?: unknown }).changes;
  return typeof changes === "number" ? changes : 0;
}
