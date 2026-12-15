export function ListPagination({
  count,
  limit,
  offset,
  onOffsetChange,
  disabled = false,
  className,
}: {
  count: number;
  limit: number;
  offset: number;
  onOffsetChange: (offset: number) => void;
  disabled?: boolean;
  className?: string;
}) {
  if (count <= 0 || limit <= 0) {
    return null;
  }

  const safeOffset = Math.max(0, Math.min(offset, Math.max(0, count - 1)));
  const start = safeOffset + 1;
  const end = Math.min(safeOffset + limit, count);
  const hasMultiplePages = count > limit || safeOffset > 0;
  if (!hasMultiplePages) {
    return null;
  }

  return (
    <nav
      aria-label="Pagination"
      className={`flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground ${
        className ?? ""
      }`.trim()}
    >
      <span>
        Showing {start}–{end} of {count}
      </span>
      <span className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onOffsetChange(Math.max(0, safeOffset - limit))}
          disabled={disabled || safeOffset === 0}
          className="h-8 rounded-md border px-3 disabled:opacity-50"
        >
          Previous
        </button>
        <button
          type="button"
          onClick={() => onOffsetChange(safeOffset + limit)}
          disabled={disabled || end >= count}
          className="h-8 rounded-md border px-3 disabled:opacity-50"
        >
          Next
        </button>
      </span>
    </nav>
  );
}
