import { ChevronLeft, ChevronRight } from "lucide-react";
import { listPageInfo } from "./-customer-helpers";

export function ListPagination({
  count,
  offset,
  limit,
  onOffsetChange,
  label,
}: {
  count: number;
  offset: number;
  limit: number;
  onOffsetChange: (offset: number) => void;
  label: string;
}) {
  const page = listPageInfo(offset, limit, count);
  if (page.count === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
      <span>
        Showing {page.start}–{page.end} of {page.count} {label}
      </span>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() =>
            onOffsetChange(Math.max(0, page.offset - page.limit))
          }
          disabled={!page.hasPrevious}
          className="inline-flex h-7 items-center gap-1 rounded-md border px-2 disabled:opacity-40"
          aria-label={`Previous ${label}`}
        >
          <ChevronLeft className="h-3.5 w-3.5" /> Previous
        </button>
        <button
          type="button"
          onClick={() => onOffsetChange(page.offset + page.limit)}
          disabled={!page.hasNext}
          className="inline-flex h-7 items-center gap-1 rounded-md border px-2 disabled:opacity-40"
          aria-label={`Next ${label}`}
        >
          Next <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
