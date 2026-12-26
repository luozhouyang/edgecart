import { LoadMoreButton } from "@/components/admin/load-more-button";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { MetadataField } from "@/components/admin/metadata-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SelectField } from "@/components/common/select-field";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useLoadMoreList } from "@/hooks/use-load-more-list";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  buildCategoryUpdatePayload,
  parseMetadataJson,
} from "@/lib/admin/editor-payloads";
import type { Metadata, ProductCategoryDTO } from "@edgecart/contract";
import { useState, type FormEvent } from "react";

const CATALOG_PAGE_SIZE = 100;

export function CategoryEditDialog({
  category,
  onClose,
  onSaved,
}: {
  category: ProductCategoryDTO;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const { storeId, api } = useAdminApi();
  const parentCategories = useLoadMoreList<ProductCategoryDTO>({
    key: storeId ? ["admin-category-parent-options", storeId] : null,
    pageSize: CATALOG_PAGE_SIZE,
    fetchPage: async (offset, limit) => {
      if (!api) return { items: [], count: 0 };
      const body = await api.categories.list({ limit, offset });
      return { items: body.categories, count: body.count };
    },
  });
  const [form, setForm] = useState({
    name: category.name,
    handle: category.handle,
    description: category.description ?? "",
    parentCategoryId: category.parentCategoryId ?? "",
    rank: String(category.rank ?? 0),
    isActive: category.isActive,
    isInternal: category.isInternal,
    metadata: JSON.stringify(category.metadata ?? {}, null, 2),
  });
  const [saving, setSaving] = useState(false);
  const [metafieldDirty, setMetafieldDirty] = useState(false);
  const [metafieldSaving, setMetafieldSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function updateField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function requestClose() {
    if (saving) {
      return;
    }
    if (metafieldSaving) {
      setError(
        "Metafield changes are still saving. Wait for them to finish before closing."
      );
      return;
    }
    if (metafieldDirty) {
      const confirmed = await confirm({
        title: "Discard unsaved changes?",
        description:
          "Discard unsaved metafield changes and close the category editor?",
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!confirmed) return;
    }
    onClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) {
      return;
    }
    if (metafieldSaving) {
      setError(
        "Metafield changes are still saving. Wait for them to finish before saving the category."
      );
      return;
    }
    if (metafieldDirty) {
      const confirmed = await confirm({
        title: "Discard unsaved changes?",
        description:
          "Unsaved metafield changes will be discarded if you save the category now. Continue?",
        confirmLabel: "Continue",
        destructive: true,
      });
      if (!confirmed) return;
    }

    let metadata: Metadata;
    try {
      metadata = parseMetadataJson(form.metadata);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid metadata.");
      return;
    }

    const payload = buildCategoryUpdatePayload(category, {
      name: form.name,
      handle: form.handle,
      description: form.description,
      parentCategoryId: form.parentCategoryId,
      rank: form.rank,
      isActive: form.isActive,
      isInternal: form.isInternal,
      metadata,
    });

    setError(null);
    setSaving(true);

    try {
      if (Object.keys(payload).length > 0) {
        if (!api) {
          throw new Error("Select a store before editing categories.");
        }
        await api.categories.update(category.id, {
          ...payload,
          updatedAt: category.updatedAt,
        });
      }
      await onSaved();
      onClose();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void requestClose();
      }}
    >
      <DialogContent className="gap-0 p-0 sm:max-w-[32rem]">
        <form onSubmit={handleSubmit} className="flex flex-col">
          <DialogHeader className="space-y-1 border-b p-5">
            <DialogTitle>Edit category</DialogTitle>
            <DialogDescription>
              Move the category by choosing another parent. Cycles are
              rejected.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
            <Label
              htmlFor="edit-category-name"
              className="flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Name</span>
              <Input
                id="edit-category-name"
                value={form.name}
                onChange={(event) => updateField("name", event.target.value)}
                required
                maxLength={200}
              />
            </Label>
            <Label
              htmlFor="edit-category-handle"
              className="flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Handle</span>
              <Input
                id="edit-category-handle"
                value={form.handle}
                onChange={(event) => updateField("handle", event.target.value)}
                maxLength={80}
              />
            </Label>
            <Label
              htmlFor="edit-category-description"
              className="flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Description</span>
              <Textarea
                id="edit-category-description"
                value={form.description}
                onChange={(event) =>
                  updateField("description", event.target.value)
                }
                rows={3}
                className="resize-y"
              />
            </Label>
            <div className="flex flex-col gap-1 text-sm">
              <Label
                htmlFor="edit-category-parent"
                className="flex-col items-start gap-1 font-normal"
              >
                <span className="text-muted-foreground">Parent category</span>
                <SelectField
                  id="edit-category-parent"
                  value={form.parentCategoryId}
                  onValueChange={(next) =>
                    updateField("parentCategoryId", next)
                  }
                  placeholder="No parent"
                  options={[
                    { value: "", label: "No parent" },
                    ...parentCategories.items
                      .filter((entry) => entry.id !== category.id)
                      .map((entry) => ({
                        value: entry.id,
                        label: entry.name,
                      })),
                  ]}
                />
              </Label>
              <LoadMoreButton
                count={parentCategories.count}
                loaded={parentCategories.items.length}
                loading={parentCategories.isLoadingMore}
                onLoadMore={parentCategories.loadMore}
                label="categories"
              />
            </div>
            <Label
              htmlFor="edit-category-rank"
              className="flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Rank</span>
              <Input
                id="edit-category-rank"
                type="number"
                value={form.rank}
                onChange={(event) => updateField("rank", event.target.value)}
              />
            </Label>
            <MetadataField
              value={form.metadata}
              onChange={(value) => updateField("metadata", value)}
              disabled={saving}
            />
            <MetafieldsEditor
              ownerType="category"
              ownerId={category.id}
              onDirtyChange={setMetafieldDirty}
              onSavingChange={setMetafieldSaving}
            />
            <Label
              htmlFor="edit-category-active"
              className="flex items-center gap-2 font-normal"
            >
              <Checkbox
                id="edit-category-active"
                checked={form.isActive}
                onCheckedChange={(checked) =>
                  updateField("isActive", checked)
                }
              />
              Active in the storefront
            </Label>
            <Label
              htmlFor="edit-category-internal"
              className="flex items-center gap-2 font-normal"
            >
              <Checkbox
                id="edit-category-internal"
                checked={form.isInternal}
                onCheckedChange={(checked) =>
                  updateField("isInternal", checked)
                }
              />
              Internal category
            </Label>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <DialogFooter className="mx-0 mb-0 rounded-none border-t bg-transparent p-5">
            <Button
              type="button"
              variant="outline"
              onClick={() => void requestClose()}
              disabled={saving || metafieldSaving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving || metafieldSaving}>
              {saving ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
