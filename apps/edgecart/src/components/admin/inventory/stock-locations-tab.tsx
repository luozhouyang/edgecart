import { ListPagination } from "@/components/admin/list-pagination";
import {
  INVENTORY_PAGE_SIZE,
  type TabProps,
} from "@/components/admin/inventory/inventory-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import type { StockLocationDTO } from "@edgecart/contract";
import { MapPin, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

export function StockLocationsTab({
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
  const confirm = useConfirm();
  const { api } = useAdminApi();
  const [name, setName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  async function addLocation(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    onError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.stockLocations.create({ name: name.trim() });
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
      if (!api) throw new Error("Select a store first.");
      await api.stockLocations.update(editingId, { name: editingName.trim() });
      setEditingId(null);
      setEditingName("");
      await onChanged();
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  async function removeLocation(location: StockLocationDTO) {
    const confirmed = await confirm({
      title: "Delete stock location?",
      description: `Delete "${location.name}"?`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    onError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.stockLocations.delete(location.id);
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
        <Label
          htmlFor="stock-location-name"
          className="flex w-56 flex-col items-start gap-1 font-normal"
        >
          <span className="text-muted-foreground">Name</span>
          <Input
            id="stock-location-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </Label>
        <Button type="submit" variant="outline">
          <Plus className="h-4 w-4" /> Add location
        </Button>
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
                  <Input
                    aria-label={`Rename ${location.name}`}
                    value={editingName}
                    onChange={(event) => setEditingName(event.target.value)}
                    required
                    autoFocus
                    className="w-56"
                  />
                  <Button type="submit" variant="outline">
                    Save
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setEditingId(null);
                      setEditingName("");
                    }}
                  >
                    Cancel
                  </Button>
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
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={() => {
                      setEditingId(location.id);
                      setEditingName(location.name);
                    }}
                    className="h-auto p-0 text-muted-foreground hover:text-foreground"
                  >
                    Rename
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void removeLocation(location)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Delete ${location.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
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
