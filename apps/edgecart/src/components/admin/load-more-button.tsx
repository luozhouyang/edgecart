import { Button } from "@/components/ui/button";
import { cn } from "cn";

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
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground",
        className
      )}
    >
      <span>
        Showing {loaded} of {count} {label}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onLoadMore}
        disabled={loading}
        className="px-2.5 font-medium text-xs text-foreground"
      >
        {loading ? "Loading…" : `Load more (${remaining} remaining)`}
      </Button>
    </div>
  );
}
