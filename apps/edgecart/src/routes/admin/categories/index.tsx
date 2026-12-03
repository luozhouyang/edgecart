import { useAdminRequest } from "@/hooks/use-admin-orders";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  ProductCategoryDTO,
  ProductCollectionDTO,
} from "@edgecart/commerce";
import { createFileRoute } from "@tanstack/react-router";
import { FolderTree, Plus, Tag, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/categories/")({
  head: () => ({ meta: [{ title: "Catalog — EdgeCart" }] }),
  component: CategoriesPage,
});

interface CategoryListResponse {
  categories: ProductCategoryDTO[];
  count: number;
}

interface CollectionListResponse {
  collections: ProductCollectionDTO[];
  count: number;
}

function CategoriesPage() {
  const { currentStoreId } = useCurrentStore();
  const { request } = useAdminRequest();
  const { data: categoryData, error: categoryError, mutate: mutateCategories } =
    useSWR<CategoryListResponse>(
      currentStoreId ? ["admin-categories", currentStoreId] : null,
      () => request!<CategoryListResponse>("/categories?limit=100"),
      { revalidateOnFocus: false }
    );
  const {
    data: collectionData,
    error: collectionError,
    mutate: mutateCollections,
  } = useSWR<CollectionListResponse>(
    currentStoreId ? ["admin-collections", currentStoreId] : null,
    () => request!<CollectionListResponse>("/collections?limit=100"),
    { revalidateOnFocus: false }
  );

  const [categoryName, setCategoryName] = useState("");
  const [categoryHandle, setCategoryHandle] = useState("");
  const [collectionTitle, setCollectionTitle] = useState("");
  const [collectionHandle, setCollectionHandle] = useState("");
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
                  <button
                    type="button"
                    onClick={() => remove("categories", category.id)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Delete ${category.name}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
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
                  <button
                    type="button"
                    onClick={() => remove("collections", collection.id)}
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={`Delete ${collection.title}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
