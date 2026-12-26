import { LinkedVariants } from "@/components/admin/inventory/linked-variants";
import {
  INVENTORY_PAGE_SIZE,
  type TabProps,
} from "@/components/admin/inventory/inventory-types";
import { ListPagination } from "@/components/admin/list-pagination";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import type { InventoryItemDTO } from "@edgecart/contract";
import { Package, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

export function InventoryItemsTab({
  items,
  count,
  offset,
  onOffsetChange,
  onChanged,
  onError,
}: TabProps & {
  items: InventoryItemDTO[];
  count: number;
  offset: number;
  onOffsetChange: (offset: number) => void;
}) {
  const confirm = useConfirm();
  const { api } = useAdminApi();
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
      if (!api) throw new Error("Select a store first.");
      await api.inventoryItems.create({
        ...(sku.trim() ? { sku: sku.trim() } : {}),
        ...(title.trim() ? { title: title.trim() } : {}),
        requiresShipping,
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
      if (!api) throw new Error("Select a store first.");
      await api.inventoryItems.update(item.id, {
        title: editTitle.trim(),
        sku: editSku.trim(),
        requiresShipping: editRequiresShipping,
      });
      setEditingId(null);
      await onChanged();
    } catch (cause) {
      onError(adminErrorMessage(cause));
    }
  }

  async function removeItem(item: InventoryItemDTO) {
    const confirmed = await confirm({
      title: "Delete inventory item?",
      description: "Delete this inventory item and its stock levels?",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    onError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      await api.inventoryItems.delete(item.id);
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
        <Label
          htmlFor="inventory-item-sku"
          className="flex w-44 flex-col items-start gap-1 font-normal"
        >
          <span className="text-muted-foreground">SKU</span>
          <Input
            id="inventory-item-sku"
            value={sku}
            onChange={(event) => setSku(event.target.value)}
          />
        </Label>
        <Label
          htmlFor="inventory-item-title"
          className="flex w-56 flex-col items-start gap-1 font-normal"
        >
          <span className="text-muted-foreground">Title</span>
          <Input
            id="inventory-item-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Label>
        <Label
          htmlFor="inventory-item-requires-shipping"
          className="flex h-8 items-center gap-2 font-normal"
        >
          <Checkbox
            id="inventory-item-requires-shipping"
            checked={requiresShipping}
            onCheckedChange={(checked) => setRequiresShipping(checked)}
          />
          Requires shipping
        </Label>
        <Button type="submit" variant="outline">
          <Plus className="h-4 w-4" /> Add item
        </Button>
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
                <Label
                  htmlFor={`edit-inventory-item-title-${item.id}`}
                  className="flex w-56 flex-col items-start gap-1 font-normal"
                >
                  <span className="text-muted-foreground">Title</span>
                  <Input
                    id={`edit-inventory-item-title-${item.id}`}
                    value={editTitle}
                    onChange={(event) => setEditTitle(event.target.value)}
                  />
                </Label>
                <Label
                  htmlFor={`edit-inventory-item-sku-${item.id}`}
                  className="flex w-44 flex-col items-start gap-1 font-normal"
                >
                  <span className="text-muted-foreground">SKU</span>
                  <Input
                    id={`edit-inventory-item-sku-${item.id}`}
                    value={editSku}
                    onChange={(event) => setEditSku(event.target.value)}
                  />
                </Label>
                <Label
                  htmlFor={`edit-inventory-item-shipping-${item.id}`}
                  className="flex h-8 items-center gap-2 font-normal"
                >
                  <Checkbox
                    id={`edit-inventory-item-shipping-${item.id}`}
                    checked={editRequiresShipping}
                    onCheckedChange={(checked) =>
                      setEditRequiresShipping(checked)
                    }
                  />
                  Requires shipping
                </Label>
                <Button type="submit" variant="outline">
                  Save
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setEditingId(null)}
                >
                  Cancel
                </Button>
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
                  <LinkedVariants itemId={item.id} />
                </div>
                <span className="flex items-center gap-3">
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    onClick={() => startEditing(item)}
                    className="h-auto p-0 text-muted-foreground hover:text-foreground"
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void removeItem(item)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Delete ${item.title ?? item.sku ?? item.id}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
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
