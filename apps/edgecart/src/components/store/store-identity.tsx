import { Link } from "@tanstack/react-router";
import { ShoppingBag, Store as StoreIcon } from "lucide-react";

import { useCurrentStore } from "@/hooks/use-stores";
import { cn } from "@/lib/utils";

/**
 * The deployment has one store. The header shows its identity and a shortcut
 * to the storefront; store settings live behind the header Settings button.
 */
export function StoreIdentity({ className }: { className?: string }) {
  const { currentStore } = useCurrentStore();

  if (!currentStore) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex h-12 w-full items-center gap-3 rounded-md px-2 py-1.5 text-sm",
        className
      )}
    >
      {currentStore.logoUrl ? (
        <img
          src={currentStore.logoUrl}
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
      <Link
        to="/"
        target="_blank"
        rel="noreferrer"
        aria-label="Open storefront"
        title="Open storefront"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <ShoppingBag className="h-4 w-4" />
      </Link>
    </div>
  );
}
