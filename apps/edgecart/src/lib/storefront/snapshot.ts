export interface SnapshotRetryEvent {
  attempt: number;
  before: string;
  after: string;
}

export interface SnapshotUnstableEvent {
  attempts: number;
  before: string;
  after: string;
}

export interface StableSnapshotOptions<T> {
  /** Cheap fingerprint of the data the loader reads. */
  readRevision: () => Promise<string>;
  /** The page-data reads that should observe one consistent revision. */
  load: () => Promise<T>;
  /** Total load attempts, including the first. Defaults to two. */
  attempts?: number;
  onRetry?: (event: SnapshotRetryEvent) => void;
  onUnstable?: (event: SnapshotUnstableEvent) => void;
}

/**
 * Reads page data across independent D1 queries and retries when a write
 * changed the dataset while it was being read. D1 cannot wrap arbitrary
 * service calls in one transaction, so this optimistic guard gives repeatable
 * reads: a returned snapshot is one no interleaved write observed.
 */
export async function readStableSnapshot<T>(
  options: StableSnapshotOptions<T>
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 2);

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const before = await options.readRevision();
    const value = await options.load();
    const after = await options.readRevision();
    if (before === after) return value;

    const event = { attempt, before, after };
    if (attempt < attempts) {
      options.onRetry?.(event);
      continue;
    }
    options.onUnstable?.({ attempts, before, after });
    return value;
  }

  throw new Error("unreachable");
}
