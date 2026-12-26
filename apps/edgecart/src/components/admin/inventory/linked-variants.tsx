import { Button } from "@/components/ui/button";
import { useAdminApi } from "@/hooks/use-admin-api";
import type { InventoryItemVariantDTO } from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

export function LinkedVariants({ itemId }: { itemId: string }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="mt-1 text-xs text-muted-foreground">
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        className="h-auto p-0 underline-offset-2"
      >
        {expanded ? "Hide linked variants" : "Show linked variants"}
      </Button>
      {expanded ? (
        <div className="mt-1">
          <LinkedVariantList itemId={itemId} />
        </div>
      ) : null}
    </div>
  );
}

function LinkedVariantList({ itemId }: { itemId: string }) {
  const { storeId, api } = useAdminApi();
  const { data, error } = useQuery<InventoryItemVariantDTO[]>({
    queryKey: ["admin-inventory-item-variants", storeId, itemId],
    queryFn: () => api!.inventoryItems.listVariants(itemId),
    enabled: Boolean(storeId && api),
  });

  if (error) {
    return (
      <span className="text-destructive">
        Linked variants could not be loaded.
      </span>
    );
  }

  if (!data) {
    return <span>Loading linked variants…</span>;
  }

  return (
    <span>
      {data.length > 0
        ? `Linked variants: ${data
            .map(
              (variant) =>
                `${variant.productTitle} · ${variant.variantTitle}${
                  variant.sku ? ` (${variant.sku})` : ""
                }`
            )
            .join(", ")}`
        : "No linked variants"}
    </span>
  );
}
