import { ListPagination } from "@/components/admin/list-pagination";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  InventoryItemDTO,
  InventoryItemVariantDTO,
  InventoryLevelDTO,
  StockLocationDTO,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { MapPin, Minus, Package, Plus, Trash2, Warehouse } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/inventory/")({
  head: () => ({ meta: [{ title: "Inventory — EdgeCart" }] }),
  component: InventoryPage,
});

interface StockLocationListResponse {
  stockLocations: StockLocationDTO[];
  count: number;
  limit: number;
  offset: number;
}

interface InventoryItemListResponse {
  inventoryItems: InventoryItemDTO[];
  count: number;
  limit: number;
  offset: number;
}

const INVENTORY_PAGE_SIZE = 100;

type InventoryTab = "locations" | "items" | "levels";

const TABS: { id: InventoryTab; label: string; icon: typeof Warehouse }[] = [
  { id: "locations", label: "Stock locations", icon: MapPin },
  { id: "items", label: "Inventory items", icon: Package },
  { id: "levels", label: "Location levels", icon: Warehouse },
];

function InventoryPage() {
  const { currentStoreId } = useCurrentStore();
  const { request, api } = useAdminRequest();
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
    () =>
      request!<StockLocationListResponse>(
        `/stock-locations?limit=${INVENTORY_PAGE_SIZE}&offset=${locationOffset}`
      ),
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
    () =>
      request!<InventoryItemListResponse>(
        `/inventory-items?limit=${INVENTORY_PAGE_SIZE}&offset=${itemOffset}`
      ),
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

      <div role="tablist" className="flex flex-wrap gap-1 border-b">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => {
              setError(null);
              setTab(id);
            }}
            className={
              tab === id
                ? "-mb-px inline-flex items-center gap-1.5 border-b-2 border-foreground px-3 py-2 text-sm font-medium"
                : "-mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
            }
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      {(error || locationError || itemError) && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error ?? adminErrorMessage(locationError ?? itemError)}
        </div>
      )}

      {tab === "locations" && (
        <StockLocationsTab
          request={request}
          locations={locations}
          count={locationData?.count ?? 0}
          offset={locationOffset}
          onOffsetChange={setLocationOffset}
          onChanged={mutateLocations}
          onError={setError}
        />
      )}

      {tab === "items" && (
        <InventoryItemsTab
          request={request}
          api={api}
          storeId={currentStoreId}
          items={items}
          count={itemData?.count ?? 0}
          offset={itemOffset}
          onOffsetChange={setItemOffset}
          onChanged={mutateItems}
          onError={setError}
        />
      )}

      {tab === "levels" && (
        <LocationLevelsTab
          request={request}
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
      )}
    </div>
  );
}

type AdminRequest = NonNullable<
  ReturnType<typeof useAdminRequest>["request"]
>;

type AdminApiClient = NonNullable<ReturnType<typeof useAdminRequest>["api"]>;

interface TabProps {
  request: AdminRequest | null;
  onChanged: () => Promise<unknown>;
  onError: (message: string | null) => void;
}

function StockLocationsTab({
  request,
  locations,
  count,
  offset,
  onOffsetChange,
  onChanged,
  onError,
}: TabProps & {
  locations: StockLocationDTO[];
  count: number;
  offset: number;
  onOffsetChange: (offset: number) => void;
}) {
  const [name, setName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  async function addLocation(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    onError(null);
    try {
      await request!("/stock-locations", { body: { name: name.trim() } });
      setName("");
      await onChanged();
      if (offset !== 0) {
        onOffsetChange(0);
      }
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  async function renameLocation(event: FormEvent) {
    event.preventDefault();
    if (!editingId || !editingName.trim()) return;
    onError(null);
    try {
      await request!(`/stock-locations/${editingId}`, {
        body: { name: editingName.trim() },
      });
      setEditingId(null);
      setEditingName("");
      await onChanged();
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  async function removeLocation(location: StockLocationDTO) {
    if (!window.confirm(`Delete "${location.name}"?`)) return;
    onError(null);
    try {
      await request!(`/stock-locations/${location.id}`, { method: "DELETE" });
      await onChanged();
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  return (
    <section className="space-y-4 rounded-lg border bg-card p-5">
      <div className="flex items-center gap-2">
        <MapPin className="h-4 w-4" />
        <h2 className="text-base font-semibold">Stock locations</h2>
      </div>
      <form onSubmit={addLocation} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Name</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            className="h-8 w-56 rounded-md border bg-transparent px-2"
          />
        </label>
        <button
          type="submit"
          className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
        >
          <Plus className="h-4 w-4" /> Add location
        </button>
      </form>
      <div className="divide-y rounded-md border">
        {locations.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            No stock locations yet.
          </p>
        ) : (
          locations.map((location) => (
            <div
              key={location.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
            >
              {editingId === location.id ? (
                <form
                  onSubmit={renameLocation}
                  className="flex items-center gap-2"
                >
                  <input
                    value={editingName}
                    onChange={(event) => setEditingName(event.target.value)}
                    required
                    autoFocus
                    className="h-8 w-56 rounded-md border bg-transparent px-2"
                  />
                  <button
                    type="submit"
                    className="inline-flex h-8 items-center rounded-md border px-3"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(null);
                      setEditingName("");
                    }}
                    className="inline-flex h-8 items-center rounded-md px-2 text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <span>
                  <span className="font-medium">{location.name}</span>
                  {location.address?.city ? (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {location.address.city}
                    </span>
                  ) : null}
                </span>
              )}
              {editingId === location.id ? null : (
                <span className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingId(location.id);
                      setEditingName(location.name);
                    }}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    onClick={() => removeLocation(location)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Delete ${location.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </span>
              )}
            </div>
          ))
        )}
      </div>
      <ListPagination
        count={count}
        limit={INVENTORY_PAGE_SIZE}
        offset={offset}
        onOffsetChange={onOffsetChange}
      />
    </section>
  );
}

function InventoryItemsTab({
  request,
  api,
  storeId,
  items,
  count,
  offset,
  onOffsetChange,
  onChanged,
  onError,
}: TabProps & {
  api: AdminApiClient | null;
  storeId: string;
  items: InventoryItemDTO[];
  count: number;
  offset: number;
  onOffsetChange: (offset: number) => void;
}) {
  const [sku, setSku] = useState("");
  const [title, setTitle] = useState("");
  const [requiresShipping, setRequiresShipping] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editSku, setEditSku] = useState("");
  const [editRequiresShipping, setEditRequiresShipping] = useState(true);

  function startEditing(item: InventoryItemDTO) {
    setEditingId(item.id);
    setEditTitle(item.title ?? "");
    setEditSku(item.sku ?? "");
    setEditRequiresShipping(item.requiresShipping);
  }

  async function addItem(event: FormEvent) {
    event.preventDefault();
    if (!sku.trim() && !title.trim()) {
      onError("Provide a SKU or a title for the inventory item.");
      return;
    }
    onError(null);
    try {
      await request!("/inventory-items", {
        body: {
          ...(sku.trim() ? { sku: sku.trim() } : {}),
          ...(title.trim() ? { title: title.trim() } : {}),
          requiresShipping,
        },
      });
      setSku("");
      setTitle("");
      setRequiresShipping(true);
      await onChanged();
      if (offset !== 0) {
        onOffsetChange(0);
      }
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  async function saveItem(event: FormEvent, item: InventoryItemDTO) {
    event.preventDefault();
    onError(null);
    try {
      await request!(`/inventory-items/${item.id}`, {
        body: {
          title: editTitle.trim(),
          sku: editSku.trim(),
          requiresShipping: editRequiresShipping,
        },
      });
      setEditingId(null);
      await onChanged();
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  async function removeItem(item: InventoryItemDTO) {
    if (!window.confirm("Delete this inventory item and its stock levels?")) {
      return;
    }
    onError(null);
    try {
      await request!(`/inventory-items/${item.id}`, { method: "DELETE" });
      await onChanged();
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  return (
    <section className="space-y-4 rounded-lg border bg-card p-5">
      <div className="flex items-center gap-2">
        <Package className="h-4 w-4" />
        <h2 className="text-base font-semibold">Inventory items</h2>
      </div>
      <form onSubmit={addItem} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">SKU</span>
          <input
            value={sku}
            onChange={(event) => setSku(event.target.value)}
            className="h-8 w-44 rounded-md border bg-transparent px-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Title</span>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="h-8 w-56 rounded-md border bg-transparent px-2"
          />
        </label>
        <label className="flex h-8 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={requiresShipping}
            onChange={(event) => setRequiresShipping(event.target.checked)}
          />
          Requires shipping
        </label>
        <button
          type="submit"
          className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
        >
          <Plus className="h-4 w-4" /> Add item
        </button>
      </form>
      <div className="divide-y rounded-md border">
        {items.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            No inventory items yet.
          </p>
        ) : (
          items.map((item) =>
            editingId === item.id ? (
              <form
                key={item.id}
                onSubmit={(event) => saveItem(event, item)}
                className="flex flex-wrap items-end gap-2 px-3 py-3 text-sm"
              >
                <label className="flex flex-col gap-1">
                  <span className="text-muted-foreground">Title</span>
                  <input
                    value={editTitle}
                    onChange={(event) => setEditTitle(event.target.value)}
                    className="h-8 w-56 rounded-md border bg-transparent px-2"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-muted-foreground">SKU</span>
                  <input
                    value={editSku}
                    onChange={(event) => setEditSku(event.target.value)}
                    className="h-8 w-44 rounded-md border bg-transparent px-2"
                  />
                </label>
                <label className="flex h-8 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={editRequiresShipping}
                    onChange={(event) =>
                      setEditRequiresShipping(event.target.checked)
                    }
                  />
                  Requires shipping
                </label>
                <button
                  type="submit"
                  className="inline-flex h-8 items-center rounded-md border px-3"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  className="inline-flex h-8 items-center rounded-md px-2 text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </button>
              </form>
            ) : (
              <div
                key={item.id}
                className="flex flex-wrap items-start justify-between gap-3 px-3 py-2 text-sm"
              >
                <div className="min-w-0">
                  <span className="font-medium">
                    {item.title ?? item.sku ?? item.id}
                  </span>
                  {item.sku ? (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {item.sku}
                    </span>
                  ) : null}
                  <span className="ml-2 text-xs text-muted-foreground">
                    {item.locationLevels.length} location
                    {item.locationLevels.length === 1 ? "" : "s"} ·{" "}
                    {item.requiresShipping
                      ? "requires shipping"
                      : "no shipping required"}
                  </span>
                  <LinkedVariants
                    api={api}
                    storeId={storeId}
                    itemId={item.id}
                  />
                </div>
                <span className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => startEditing(item)}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => removeItem(item)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Delete ${item.title ?? item.sku ?? item.id}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </span>
              </div>
            )
          )
        )}
      </div>
      <ListPagination
        count={count}
        limit={INVENTORY_PAGE_SIZE}
        offset={offset}
        onOffsetChange={onOffsetChange}
      />
      <p className="text-xs text-muted-foreground">
        Variant links are managed from the product editor.
      </p>
    </section>
  );
}

function LinkedVariants({
  api,
  storeId,
  itemId,
}: {
  api: AdminApiClient | null;
  storeId: string;
  itemId: string;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="mt-1 text-xs text-muted-foreground">
      <button
        type="button"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        className="underline-offset-2 hover:text-foreground hover:underline"
      >
        {expanded ? "Hide linked variants" : "Show linked variants"}
      </button>
      {expanded ? (
        <div className="mt-1">
          <LinkedVariantList api={api} storeId={storeId} itemId={itemId} />
        </div>
      ) : null}
    </div>
  );
}

function LinkedVariantList({
  api,
  storeId,
  itemId,
}: {
  api: AdminApiClient | null;
  storeId: string;
  itemId: string;
}) {
  const { data, error } = useSWR<InventoryItemVariantDTO[]>(
    storeId && api
      ? ["admin-inventory-item-variants", storeId, itemId]
      : null,
    () => api!.inventoryItems.listVariants(itemId),
    { revalidateOnFocus: false }
  );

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

function LocationLevelsTab({
  request,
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
      await request!(
        `/inventory-items/${item.id}/location-levels/${selectedLocationId}/adjust`,
        { body: { delta: sign * quantity } }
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
      await request!(`/inventory-items/${item.id}/location-levels`, {
        body: { locationId: selectedLocationId, stockedQuantity: quantity },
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
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Location</span>
            <select
              value={selectedLocationId}
              onChange={(event) => {
                onError(null);
                setLocationId(event.target.value);
              }}
              className="h-8 w-64 rounded-md border bg-transparent px-2"
            >
              {locations.map((location) => (
                <option key={location.id} value={location.id}>
                  {location.name}
                </option>
              ))}
            </select>
          </label>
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
                    <input
                      value={quantityFor(item.id)}
                      onChange={(event) => setQuantity(item.id, event.target.value)}
                      inputMode="numeric"
                      aria-label={`Adjustment quantity for ${item.title ?? item.sku ?? item.id}`}
                      className="h-8 w-20 rounded-md border bg-transparent px-2"
                    />
                    {level ? (
                      <>
                        <button
                          type="button"
                          onClick={() => adjust(item, 1)}
                          className="inline-flex h-8 items-center gap-1 rounded-md border px-2"
                          aria-label="Add stock"
                        >
                          <Plus className="h-4 w-4" /> Add
                        </button>
                        <button
                          type="button"
                          onClick={() => adjust(item, -1)}
                          className="inline-flex h-8 items-center gap-1 rounded-md border px-2"
                          aria-label="Remove stock"
                        >
                          <Minus className="h-4 w-4" /> Remove
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => createLevel(item)}
                        className="inline-flex h-8 items-center gap-1 rounded-md border px-2"
                      >
                        <Plus className="h-4 w-4" /> Set stock
                      </button>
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
