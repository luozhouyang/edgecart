import { ListPagination } from "@/components/admin/list-pagination";
import { LoadMoreButton } from "@/components/admin/load-more-button";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { MetadataField } from "@/components/admin/metadata-field";
import { Button } from "@/components/ui/button";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useLoadMoreList } from "@/hooks/use-load-more-list";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { AdminRequest } from "@edgecart/admin-api";
import type {
  Metadata,
  ProductCategoryDTO,
  ProductCollectionDTO,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { FolderTree, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import {
  buildCategoryUpdatePayload,
  buildCollectionUpdatePayload,
  parseMetadataJson,
} from "../-editor-payloads";

export const Route = createFileRoute("/admin/categories/")({
  head: () => ({ meta: [{ title: "Catalog — EdgeCart" }] }),
  component: CategoriesPage,
});

const CATALOG_PAGE_SIZE = 100;

interface CategoryListResponse {
  categories: ProductCategoryDTO[];
  count: number;
  limit: number;
  offset: number;
}

interface CollectionListResponse {
  collections: ProductCollectionDTO[];
  count: number;
  limit: number;
  offset: number;
}

function CategoriesPage() {
  const { currentStoreId } = useCurrentStore();
  const { request } = useAdminRequest();
  const [categoryOffset, setCategoryOffset] = useState(0);
  const [collectionOffset, setCollectionOffset] = useState(0);

  useEffect(() => {
    setCategoryOffset(0);
    setCollectionOffset(0);
  }, [currentStoreId]);

  const { data: categoryData, error: categoryError, mutate: mutateCategories } =
    useSWR<CategoryListResponse>(
      currentStoreId
        ? ["admin-categories", currentStoreId, categoryOffset]
        : null,
      () =>
        request!<CategoryListResponse>(
          `/categories?limit=${CATALOG_PAGE_SIZE}&offset=${categoryOffset}`
        ),
      { revalidateOnFocus: false }
    );
  const {
    data: collectionData,
    error: collectionError,
    mutate: mutateCollections,
  } = useSWR<CollectionListResponse>(
    currentStoreId
      ? ["admin-collections", currentStoreId, collectionOffset]
      : null,
    () =>
      request!<CollectionListResponse>(
        `/collections?limit=${CATALOG_PAGE_SIZE}&offset=${collectionOffset}`
      ),
    { revalidateOnFocus: false }
  );

  useEffect(() => {
    if (
      categoryData &&
      categoryOffset > 0 &&
      categoryOffset >= categoryData.count
    ) {
      setCategoryOffset(
        Math.floor(
          Math.max(0, categoryData.count - 1) / CATALOG_PAGE_SIZE
        ) * CATALOG_PAGE_SIZE
      );
    }
  }, [categoryData, categoryOffset]);

  useEffect(() => {
    if (
      collectionData &&
      collectionOffset > 0 &&
      collectionOffset >= collectionData.count
    ) {
      setCollectionOffset(
        Math.floor(
          Math.max(0, collectionData.count - 1) / CATALOG_PAGE_SIZE
        ) * CATALOG_PAGE_SIZE
      );
    }
  }, [collectionData, collectionOffset]);

  const [categoryName, setCategoryName] = useState("");
  const [categoryHandle, setCategoryHandle] = useState("");
  const [collectionTitle, setCollectionTitle] = useState("");
  const [collectionHandle, setCollectionHandle] = useState("");
  const [editingCategory, setEditingCategory] =
    useState<ProductCategoryDTO | null>(null);
  const [editingCollection, setEditingCollection] =
    useState<ProductCollectionDTO | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!currentStoreId) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its catalog structure.
      </div>
    );
  }

  async function addCategory(event: FormEvent) {
    event.preventDefault();
    if (!categoryName.trim()) return;
    setError(null);
    try {
      await request!("/categories", {
        body: {
          name: categoryName.trim(),
          ...(categoryHandle.trim() ? { handle: categoryHandle.trim() } : {}),
        },
      });
      setCategoryName("");
      setCategoryHandle("");
      await mutateCategories();
      if (categoryOffset !== 0) {
        setCategoryOffset(0);
      }
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function addCollection(event: FormEvent) {
    event.preventDefault();
    if (!collectionTitle.trim()) return;
    setError(null);
    try {
      await request!("/collections", {
        body: {
          title: collectionTitle.trim(),
          ...(collectionHandle.trim()
            ? { handle: collectionHandle.trim() }
            : {}),
        },
      });
      setCollectionTitle("");
      setCollectionHandle("");
      await mutateCollections();
      if (collectionOffset !== 0) {
        setCollectionOffset(0);
      }
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  async function remove(kind: "categories" | "collections", id: string) {
    if (!window.confirm(`Delete this ${kind.slice(0, -1)}?`)) return;
    setError(null);
    try {
      await request!(`/${kind}/${id}`, { method: "DELETE" });
      if (kind === "categories") await mutateCategories();
      else await mutateCollections();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    }
  }

  return (
    <div className="space-y-6 p-8">
      <div>
        <h1 className="text-2xl font-bold">Catalog structure</h1>
        <p className="text-sm text-muted-foreground">
          Categories and collections group products in the storefront.
        </p>
      </div>

      {(error || categoryError || collectionError) && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error ?? adminErrorMessage(categoryError ?? collectionError)}
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <section className="space-y-4 rounded-lg border bg-card p-5">
          <div className="flex items-center gap-2">
            <FolderTree className="h-4 w-4" />
            <h2 className="text-base font-semibold">Categories</h2>
          </div>
          <form onSubmit={addCategory} className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Name</span>
              <input
                value={categoryName}
                onChange={(event) => setCategoryName(event.target.value)}
                required
                className="h-8 w-44 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Handle</span>
              <input
                value={categoryHandle}
                onChange={(event) => setCategoryHandle(event.target.value)}
                placeholder="auto"
                className="h-8 w-36 rounded-md border bg-transparent px-2"
              />
            </label>
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add
            </button>
          </form>
          <div className="divide-y rounded-md border">
            {(categoryData?.categories ?? []).length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                No categories yet.
              </p>
            ) : (
              categoryData?.categories.map((category) => (
                <div
                  key={category.id}
                  className="flex items-center justify-between px-3 py-2 text-sm"
                >
                  <span>
                    <span className="font-medium">{category.name}</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      /{category.handle}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingCategory(category)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={`Edit ${category.name}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => remove("categories", category.id)}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`Delete ${category.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
          <ListPagination
            count={categoryData?.count ?? 0}
            limit={CATALOG_PAGE_SIZE}
            offset={categoryOffset}
            onOffsetChange={setCategoryOffset}
          />
        </section>

        <section className="space-y-4 rounded-lg border bg-card p-5">
          <div className="flex items-center gap-2">
            <Tag className="h-4 w-4" />
            <h2 className="text-base font-semibold">Collections</h2>
          </div>
          <form
            onSubmit={addCollection}
            className="flex flex-wrap items-end gap-2"
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Title</span>
              <input
                value={collectionTitle}
                onChange={(event) => setCollectionTitle(event.target.value)}
                required
                className="h-8 w-44 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Handle</span>
              <input
                value={collectionHandle}
                onChange={(event) => setCollectionHandle(event.target.value)}
                placeholder="auto"
                className="h-8 w-36 rounded-md border bg-transparent px-2"
              />
            </label>
            <button
              type="submit"
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm"
            >
              <Plus className="h-4 w-4" /> Add
            </button>
          </form>
          <div className="divide-y rounded-md border">
            {(collectionData?.collections ?? []).length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                No collections yet.
              </p>
            ) : (
              collectionData?.collections.map((collection) => (
                <div
                  key={collection.id}
                  className="flex items-center justify-between px-3 py-2 text-sm"
                >
                  <span>
                    <span className="font-medium">{collection.title}</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      /{collection.handle}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingCollection(collection)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={`Edit ${collection.title}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => remove("collections", collection.id)}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`Delete ${collection.title}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </span>
                </div>
              ))
            )}
          </div>
          <ListPagination
            count={collectionData?.count ?? 0}
            limit={CATALOG_PAGE_SIZE}
            offset={collectionOffset}
            onOffsetChange={setCollectionOffset}
          />
        </section>
      </div>

      {editingCategory && request ? (
        <CategoryEditDialog
          category={editingCategory}
          storeId={currentStoreId}
          request={request}
          onClose={() => setEditingCategory(null)}
          onSaved={mutateCategories}
        />
      ) : null}

      {editingCollection && request ? (
        <CollectionEditDialog
          collection={editingCollection}
          request={request}
          onClose={() => setEditingCollection(null)}
          onSaved={mutateCollections}
        />
      ) : null}
    </div>
  );
}

function CategoryEditDialog({
  category,
  storeId,
  request,
  onClose,
  onSaved,
}: {
  category: ProductCategoryDTO;
  storeId: string;
  request: AdminRequest;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const parentCategories = useLoadMoreList<ProductCategoryDTO>({
    key: ["admin-category-parent-options", storeId],
    pageSize: CATALOG_PAGE_SIZE,
    fetchPage: async (offset, limit) => {
      const body = await request<{
        categories: ProductCategoryDTO[];
        count: number;
      }>(`/categories?limit=${limit}&offset=${offset}`);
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

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) {
        dialog.close();
      }
    };
  }, []);

  function updateField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function requestClose() {
    if (saving) {
      return;
    }
    if (metafieldSaving) {
      setError(
        "Metafield changes are still saving. Wait for them to finish before closing."
      );
      return;
    }
    if (
      metafieldDirty &&
      !window.confirm(
        "Discard unsaved metafield changes and close the category editor?"
      )
    ) {
      return;
    }
    onClose();
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    requestClose();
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
    if (
      metafieldDirty &&
      !window.confirm(
        "Unsaved metafield changes will be discarded if you save the category now. Continue?"
      )
    ) {
      return;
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
        await request(`/categories/${category.id}`, {
          body: { ...payload, updatedAt: category.updatedAt },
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
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          requestClose();
        }
      }}
      className="m-0 ml-auto h-dvh w-[min(32rem,100vw)] max-w-none rounded-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        <div className="space-y-1 border-b p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            Edit category
          </h2>
          <p className="text-sm text-muted-foreground">
            Move the category by choosing another parent. Cycles are rejected.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Name</span>
            <input
              value={form.name}
              onChange={(event) => updateField("name", event.target.value)}
              required
              maxLength={200}
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Handle</span>
            <input
              value={form.handle}
              onChange={(event) => updateField("handle", event.target.value)}
              maxLength={80}
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Description</span>
            <textarea
              value={form.description}
              onChange={(event) =>
                updateField("description", event.target.value)
              }
              rows={3}
              className="w-full resize-y rounded-md border bg-transparent px-2 py-1.5"
            />
          </label>
          <div className="flex flex-col gap-1 text-sm">
            <label className="flex flex-col gap-1">
              <span className="text-muted-foreground">Parent category</span>
              <select
                value={form.parentCategoryId}
                onChange={(event) =>
                  updateField("parentCategoryId", event.target.value)
                }
                className="h-8 rounded-md border bg-transparent px-2"
              >
                <option value="">No parent</option>
                {parentCategories.items
                  .filter((entry) => entry.id !== category.id)
                  .map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
              </select>
            </label>
            <LoadMoreButton
              count={parentCategories.count}
              loaded={parentCategories.items.length}
              loading={parentCategories.isLoadingMore}
              onLoadMore={parentCategories.loadMore}
              label="categories"
            />
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Rank</span>
            <input
              type="number"
              value={form.rank}
              onChange={(event) => updateField("rank", event.target.value)}
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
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
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(event) =>
                updateField("isActive", event.target.checked)
              }
            />
            Active in the storefront
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.isInternal}
              onChange={(event) =>
                updateField("isInternal", event.target.checked)
              }
            />
            Internal category
          </label>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex justify-end gap-2 border-t p-5">
          <Button
            type="button"
            variant="outline"
            onClick={requestClose}
            disabled={saving || metafieldSaving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving || metafieldSaving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

function CollectionEditDialog({
  collection,
  request,
  onClose,
  onSaved,
}: {
  collection: ProductCollectionDTO;
  request: AdminRequest;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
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

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) {
        dialog.close();
      }
    };
  }, []);

  function updateField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K]
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function requestClose() {
    if (saving) {
      return;
    }
    if (metafieldSaving) {
      setError(
        "Metafield changes are still saving. Wait for them to finish before closing."
      );
      return;
    }
    if (
      metafieldDirty &&
      !window.confirm(
        "Discard unsaved metafield changes and close the collection editor?"
      )
    ) {
      return;
    }
    onClose();
  }

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    requestClose();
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
    if (
      metafieldDirty &&
      !window.confirm(
        "Unsaved metafield changes will be discarded if you save the collection now. Continue?"
      )
    ) {
      return;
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
        await request(`/collections/${collection.id}`, {
          body: { ...payload, updatedAt: collection.updatedAt },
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
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current) {
          requestClose();
        }
      }}
      className="m-0 ml-auto h-dvh w-[min(32rem,100vw)] max-w-none rounded-none border-l bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      <form onSubmit={handleSubmit} className="flex h-full flex-col">
        <div className="space-y-1 border-b p-5">
          <h2 id={titleId} className="text-lg font-semibold">
            Edit collection
          </h2>
          <p className="text-sm text-muted-foreground">
            Collections group products for merchandising.
          </p>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Title</span>
            <input
              value={form.title}
              onChange={(event) => updateField("title", event.target.value)}
              required
              maxLength={200}
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Handle</span>
            <input
              value={form.handle}
              onChange={(event) => updateField("handle", event.target.value)}
              maxLength={80}
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">External ID</span>
            <input
              value={form.externalId}
              onChange={(event) =>
                updateField("externalId", event.target.value)
              }
              maxLength={100}
              className="h-8 rounded-md border bg-transparent px-2"
            />
          </label>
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

        <div className="flex justify-end gap-2 border-t p-5">
          <Button
            type="button"
            variant="outline"
            onClick={requestClose}
            disabled={saving || metafieldSaving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving || metafieldSaving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
