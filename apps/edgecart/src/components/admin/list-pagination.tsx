import { Button } from "@/components/ui/button";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination";
import { cn } from "cn";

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
  const page = Math.floor(safeOffset / limit) + 1;
  const totalPages = Math.ceil(count / limit);
  const start = safeOffset + 1;
  const end = Math.min(safeOffset + limit, count);
  const hasMultiplePages = totalPages > 1;
  if (!hasMultiplePages) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground",
        className
      )}
    >
      <span>
        Showing {start}–{end} of {count}
      </span>
      <Pagination className="mx-0 w-auto justify-end">
        <PaginationContent className="gap-2">
          <PaginationItem>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOffsetChange(Math.max(0, safeOffset - limit))}
              disabled={disabled || safeOffset === 0}
            >
              Previous
            </Button>
          </PaginationItem>
          <PaginationItem>
            <span className="px-1 text-xs text-muted-foreground">
              Page {page} of {totalPages}
            </span>
          </PaginationItem>
          <PaginationItem>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOffsetChange(safeOffset + limit)}
              disabled={disabled || end >= count}
            >
              Next
            </Button>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}
