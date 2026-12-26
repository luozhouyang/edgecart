import {
  INVENTORY_PAGE_SIZE,
  type TabProps,
} from "@/components/admin/inventory/inventory-types";
import { ListPagination } from "@/components/admin/list-pagination";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/common/select-field";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  InventoryItemDTO,
  InventoryLevelDTO,
  StockLocationDTO,
} from "@edgecart/contract";
import { Minus, Plus, Warehouse } from "lucide-react";
import { useState } from "react";

export function LocationLevelsTab({
  locations,
  items,
  locationCount,
  locationOffset,
  onLocationOffsetChange,
  itemCount,
  itemOffset,
  onItemOffsetChange,
  onChanged,
  onError,
}: TabProps & {
  locations: StockLocationDTO[];
  items: InventoryItemDTO[];
  locationCount: number;
  locationOffset: number;
  onLocationOffsetChange: (offset: number) => void;
  itemCount: number;
  itemOffset: number;
  onItemOffsetChange: (offset: number) => void;
}) {
  const { api } = useAdminApi();
  const [locationId, setLocationId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});

  const selectedLocationId = locations.some(
    (location) => location.id === locationId
  )
    ? locationId
    : locations[0]?.id ?? "";

  function quantityFor(itemId: string): string {
    return quantities[itemId] ?? "1";
  }

  function setQuantity(itemId: string, value: string) {
    setQuantities((current) => ({ ...current, [itemId]: value }));
  }

  function levelFor(item: InventoryItemDTO): InventoryLevelDTO | undefined {
    return item.locationLevels.find(
      (level) => level.locationId === selectedLocationId
    );
  }

  function parsedQuantity(item: InventoryItemDTO): number | null {
    const value = Number(quantityFor(item.id));
    return Number.isInteger(value) && value > 0 ? value : null;
  }

  async function adjust(item: InventoryItemDTO, sign: 1 | -1) {
    const quantity = parsedQuantity(item);
    if (quantity === null) {
      onError("Enter a positive whole number of units.");
      return;
    }
    onError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.inventoryItems.adjustLocationLevel(
        item.id,
        selectedLocationId,
        { delta: sign * quantity }
      );
      await onChanged();
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  async function createLevel(item: InventoryItemDTO) {
    const quantity = parsedQuantity(item);
    if (quantity === null) {
      onError("Enter a positive whole number of units.");
      return;
    }
    onError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.inventoryItems.setLocationLevel(item.id, {
        locationId: selectedLocationId,
        stockedQuantity: quantity,
      });
      await onChanged();
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  return (
    <section className="space-y-4 rounded-lg border bg-card p-5">
      <div className="flex items-center gap-2">
        <Warehouse className="h-4 w-4" />
        <h2 className="text-base font-semibold">Location levels</h2>
      </div>
      {locations.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Add a stock location before adjusting stock.
        </p>
      ) : (
        <>
          <Label
            htmlFor="inventory-level-location"
            className="flex w-64 flex-col items-start gap-1 font-normal"
          >
            <span className="text-muted-foreground">Location</span>
            <SelectField
              id="inventory-level-location"
              value={selectedLocationId}
              onValueChange={(next) => {
                onError(null);
                setLocationId(next);
              }}
              options={locations.map((location) => ({
                value: location.id,
                label: location.name,
              }))}
            />
          </Label>
          <ListPagination
            className="text-xs"
            count={locationCount}
            limit={INVENTORY_PAGE_SIZE}
            offset={locationOffset}
            onOffsetChange={onLocationOffsetChange}
          />
        </>
      )}

      {locations.length > 0 && (
        <div className="divide-y rounded-md border">
          {items.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              No inventory items to adjust.
            </p>
          ) : (
            items.map((item) => {
              const level = levelFor(item);
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 text-sm"
                >
                  <span>
                    <span className="font-medium">
                      {item.title ?? item.sku ?? item.id}
                    </span>
                    {item.sku ? (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {item.sku}
                      </span>
                    ) : null}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {level
                        ? `stocked ${level.stockedQuantity} · reserved ${level.reservedQuantity} · available ${level.availableQuantity}`
                        : "not stocked here"}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <Input
                      value={quantityFor(item.id)}
                      onChange={(event) => setQuantity(item.id, event.target.value)}
                      inputMode="numeric"
                      aria-label={`Adjustment quantity for ${item.title ?? item.sku ?? item.id}`}
                      className="w-20"
                    />
                    {level ? (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => adjust(item, 1)}
                          aria-label="Add stock"
                        >
                          <Plus className="h-4 w-4" /> Add
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => adjust(item, -1)}
                          aria-label="Remove stock"
                        >
                          <Minus className="h-4 w-4" /> Remove
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => createLevel(item)}
                      >
                        <Plus className="h-4 w-4" /> Set stock
                      </Button>
                    )}
                  </span>
                </div>
              );
            })
          )}
          <ListPagination
            className="px-3 py-2 text-xs"
            count={itemCount}
            limit={INVENTORY_PAGE_SIZE}
            offset={itemOffset}
            onOffsetChange={onItemOffsetChange}
          />
        </div>
      )}
    </section>
  );
}
