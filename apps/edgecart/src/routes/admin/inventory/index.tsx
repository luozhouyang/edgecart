import { InventoryItemsTab } from "@/components/admin/inventory/inventory-items-tab";
import { LocationLevelsTab } from "@/components/admin/inventory/location-levels-tab";
import { StockLocationsTab } from "@/components/admin/inventory/stock-locations-tab";
import { INVENTORY_PAGE_SIZE } from "@/components/admin/inventory/inventory-types";
import { Alert } from "@/components/ui/alert";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  InventoryItemDTO,
  InventoryItemListResponse,
  StockLocationDTO,
  StockLocationListResponse,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { MapPin, Package, Warehouse } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";

type InventoryTab = "locations" | "items" | "levels";

const TABS: { id: InventoryTab; label: string; icon: typeof Warehouse }[] = [
  { id: "locations", label: "Stock locations", icon: MapPin },
  { id: "items", label: "Inventory items", icon: Package },
  { id: "levels", label: "Location levels", icon: Warehouse },
];

export const Route = createFileRoute("/admin/inventory/")({
  head: () => ({ meta: [{ title: "Inventory — EdgeCart" }] }),
  component: InventoryPage,
});

function InventoryPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const [tab, setTab] = useState<InventoryTab>("locations");
  const [error, setError] = useState<string | null>(null);
  const [locationOffset, setLocationOffset] = useState(0);
  const [itemOffset, setItemOffset] = useState(0);

  useEffect(() => {
    setLocationOffset(0);
    setItemOffset(0);
  }, [currentStoreId]);

  const {
    data: locationData,
    error: locationError,
    mutate: mutateLocations,
  } = useSWR<StockLocationListResponse>(
    currentStoreId
      ? ["admin-stock-locations", currentStoreId, locationOffset]
      : null,
    () => {
      if (!api) {
        throw new Error("Select a store before loading stock locations.");
      }
      return api.stockLocations.list({
        limit: INVENTORY_PAGE_SIZE,
        offset: locationOffset,
      });
    },
    { revalidateOnFocus: false }
  );
  const {
    data: itemData,
    error: itemError,
    mutate: mutateItems,
  } = useSWR<InventoryItemListResponse>(
    currentStoreId
      ? ["admin-inventory-items", currentStoreId, itemOffset]
      : null,
    () => {
      if (!api) {
        throw new Error("Select a store before loading inventory items.");
      }
      return api.inventoryItems.list({
        limit: INVENTORY_PAGE_SIZE,
        offset: itemOffset,
      });
    },
    { revalidateOnFocus: false }
  );

  useEffect(() => {
    if (
      locationData &&
      locationOffset > 0 &&
      locationOffset >= locationData.count
    ) {
      setLocationOffset(
        Math.floor(
          Math.max(0, locationData.count - 1) / INVENTORY_PAGE_SIZE
        ) * INVENTORY_PAGE_SIZE
      );
    }
  }, [locationData, locationOffset]);

  useEffect(() => {
    if (itemData && itemOffset > 0 && itemOffset >= itemData.count) {
      setItemOffset(
        Math.floor(
          Math.max(0, itemData.count - 1) / INVENTORY_PAGE_SIZE
        ) * INVENTORY_PAGE_SIZE
      );
    }
  }, [itemData, itemOffset]);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its inventory.
      </div>
    );
  }

  const locations = locationData?.stockLocations ?? [];
  const items = itemData?.inventoryItems ?? [];

  return (
    <div className="space-y-6 p-8">
      <div>
        <h1 className="text-2xl font-bold">Inventory</h1>
        <p className="text-sm text-muted-foreground">
          Stock locations, inventory items, and the stock kept at each location.
        </p>
      </div>

      <Tabs
        value={tab}
        onValueChange={(next) => {
          if (next === "locations" || next === "items" || next === "levels") {
            setError(null);
            setTab(next);
          }
        }}
      >
        <TabsList
          variant="line"
          className="flex h-auto flex-wrap justify-start gap-1 rounded-none border-b p-0"
        >
          {TABS.map(({ id, label, icon: Icon }) => (
            <TabsTrigger key={id} value={id} className="px-3 py-2">
              <Icon className="h-4 w-4" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>

        {(error || locationError || itemError) && (
          <Alert variant="destructive">
            {error ?? adminErrorMessage(locationError ?? itemError)}
          </Alert>
        )}

        <TabsContent value="locations">
          <StockLocationsTab
            locations={locations}
            count={locationData?.count ?? 0}
            offset={locationOffset}
            onOffsetChange={setLocationOffset}
            onChanged={mutateLocations}
            onError={setError}
          />
        </TabsContent>

        <TabsContent value="items">
          <InventoryItemsTab
            items={items}
            count={itemData?.count ?? 0}
            offset={itemOffset}
            onOffsetChange={setItemOffset}
            onChanged={mutateItems}
            onError={setError}
          />
        </TabsContent>

        <TabsContent value="levels">
          <LocationLevelsTab
            locations={locations}
            items={items}
            locationCount={locationData?.count ?? 0}
            locationOffset={locationOffset}
            onLocationOffsetChange={setLocationOffset}
            itemCount={itemData?.count ?? 0}
            itemOffset={itemOffset}
            onItemOffsetChange={setItemOffset}
            onChanged={mutateItems}
            onError={setError}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
