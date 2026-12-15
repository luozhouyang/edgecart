export function LoadMoreButton({
  count,
  loaded,
  loading = false,
  onLoadMore,
  label,
  className,
}: {
  count: number;
  loaded: number;
  loading?: boolean;
  onLoadMore: () => void;
  label: string;
  className?: string;
}) {
  if (count <= loaded) {
    return null;
  }
  const remaining = count - loaded;
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground ${
        className ?? ""
      }`.trim()}
    >
      <span>
        Showing {loaded} of {count} {label}
      </span>
      <button
        type="button"
        onClick={onLoadMore}
        disabled={loading}
        className="rounded-md border px-2.5 py-1 text-xs font-medium text-foreground disabled:opacity-50"
      >
        {loading ? "Loading…" : `Load more (${remaining} remaining)`}
      </button>
    </div>
  );
}
