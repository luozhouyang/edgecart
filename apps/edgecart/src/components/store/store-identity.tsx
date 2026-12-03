import { Link } from "@tanstack/react-router";
import { Settings, Store as StoreIcon } from "lucide-react";

import { useCurrentStore } from "@/hooks/use-stores";
import { cn } from "@/lib/utils";

/**
 * The deployment has one store. This replaces the old store picker with an
 * identity block that links to the store's settings.
 */
export function StoreIdentity({ className }: { className?: string }) {
  const { currentStore } = useCurrentStore();

  if (!currentStore) {
    return null;
  }

  return (
    <Link
      to="/admin/settings/store"
      className={cn(
        "flex w-full items-center gap-3 rounded-md p-2 text-sm transition-colors hover:bg-accent",
        className
      )}
    >
      {currentStore.logo_url ? (
        <img
          src={currentStore.logo_url}
          alt=""
          className="h-9 w-9 shrink-0 rounded-md border object-cover"
        />
      ) : (
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border bg-muted">
          <StoreIcon className="h-4 w-4" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{currentStore.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {currentStore.domain ?? `/${currentStore.handle}`}
        </span>
      </span>
      <Settings className="h-4 w-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}
