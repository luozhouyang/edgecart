import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { MetadataField } from "@/components/admin/metadata-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  buildCollectionUpdatePayload,
  parseMetadataJson,
} from "@/lib/admin/editor-payloads";
import type { Metadata, ProductCollectionDTO } from "@edgecart/contract";
import { useState, type FormEvent } from "react";

export function CollectionEditDialog({
  collection,
  onClose,
  onSaved,
}: {
  collection: ProductCollectionDTO;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const { api } = useAdminApi();
  const [form, setForm] = useState({
    title: collection.title,
    handle: collection.handle,
    externalId: collection.externalId ?? "",
    metadata: JSON.stringify(collection.metadata ?? {}, null, 2),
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
          "Discard unsaved metafield changes and close the collection editor?",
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
        "Metafield changes are still saving. Wait for them to finish before saving the collection."
      );
      return;
    }
    if (metafieldDirty) {
      const confirmed = await confirm({
        title: "Discard unsaved changes?",
        description:
          "Unsaved metafield changes will be discarded if you save the collection now. Continue?",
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

    const payload = buildCollectionUpdatePayload(collection, {
      title: form.title,
      handle: form.handle,
      externalId: form.externalId,
      metadata,
    });

    setError(null);
    setSaving(true);

    try {
      if (Object.keys(payload).length > 0) {
        if (!api) {
          throw new Error("Select a store before editing collections.");
        }
        await api.collections.update(collection.id, {
          ...payload,
          updatedAt: collection.updatedAt,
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
            <DialogTitle>Edit collection</DialogTitle>
            <DialogDescription>
              Collections group products for merchandising.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
            <Label
              htmlFor="edit-collection-title"
              className="flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Title</span>
              <Input
                id="edit-collection-title"
                value={form.title}
                onChange={(event) => updateField("title", event.target.value)}
                required
                maxLength={200}
              />
            </Label>
            <Label
              htmlFor="edit-collection-handle"
              className="flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Handle</span>
              <Input
                id="edit-collection-handle"
                value={form.handle}
                onChange={(event) => updateField("handle", event.target.value)}
                maxLength={80}
              />
            </Label>
            <Label
              htmlFor="edit-collection-external-id"
              className="flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">External ID</span>
              <Input
                id="edit-collection-external-id"
                value={form.externalId}
                onChange={(event) =>
                  updateField("externalId", event.target.value)
                }
                maxLength={100}
              />
            </Label>
            <MetadataField
              value={form.metadata}
              onChange={(value) => updateField("metadata", value)}
              disabled={saving}
            />
            <MetafieldsEditor
              ownerType="collection"
              ownerId={collection.id}
              onDirtyChange={setMetafieldDirty}
              onSavingChange={setMetafieldSaving}
            />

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
