import { ListPagination } from "@/components/admin/list-pagination";
import { CategoryEditDialog } from "@/components/admin/categories/category-edit-dialog";
import { CollectionEditDialog } from "@/components/admin/categories/collection-edit-dialog";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useConfirm } from "@/components/common/confirm-dialog";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  CategoryListResponse,
  CollectionListResponse,
  ProductCategoryDTO,
  ProductCollectionDTO,
} from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { FolderTree, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import useSWR from "swr";

const CATALOG_PAGE_SIZE = 100;

export const Route = createFileRoute("/admin/categories/")({
  head: () => ({ meta: [{ title: "Catalog — EdgeCart" }] }),
  component: CategoriesPage,
});

function CategoriesPage() {
  const { currentStoreId } = useCurrentStore();
  const { api } = useAdminApi();
  const confirm = useConfirm();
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
      () => {
        if (!api) {
          throw new Error("Select a store before loading categories.");
        }
        return api.categories.list({
          limit: CATALOG_PAGE_SIZE,
          offset: categoryOffset,
        });
      },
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
    () => {
      if (!api) {
        throw new Error("Select a store before loading collections.");
      }
      return api.collections.list({
        limit: CATALOG_PAGE_SIZE,
        offset: collectionOffset,
      });
    },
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
      if (!api) throw new Error("Select a store first.");
      await api.categories.create({
        name: categoryName.trim(),
        ...(categoryHandle.trim() ? { handle: categoryHandle.trim() } : {}),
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
      if (!api) throw new Error("Select a store first.");
      await api.collections.create({
        title: collectionTitle.trim(),
        ...(collectionHandle.trim()
          ? { handle: collectionHandle.trim() }
          : {}),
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
    const kindLabel = kind === "categories" ? "category" : "collection";
    const confirmed = await confirm({
      title: `Delete ${kindLabel}?`,
      description: `Delete this ${kindLabel}?`,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!confirmed) return;
    setError(null);
    try {
      if (!api) throw new Error("Select a store first.");
      if (kind === "categories") {
        await api.categories.delete(id);
        await mutateCategories();
      } else {
        await api.collections.delete(id);
        await mutateCollections();
      }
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
        <Alert variant="destructive">
          {error ?? adminErrorMessage(categoryError ?? collectionError)}
        </Alert>
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <section className="space-y-4 rounded-lg border bg-card p-5">
          <div className="flex items-center gap-2">
            <FolderTree className="h-4 w-4" />
            <h2 className="text-base font-semibold">Categories</h2>
          </div>
          <form onSubmit={addCategory} className="flex flex-wrap items-end gap-2">
            <Label
              htmlFor="category-name"
              className="flex w-44 flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Name</span>
              <Input
                id="category-name"
                value={categoryName}
                onChange={(event) => setCategoryName(event.target.value)}
                required
              />
            </Label>
            <Label
              htmlFor="category-handle"
              className="flex w-36 flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Handle</span>
              <Input
                id="category-handle"
                value={categoryHandle}
                onChange={(event) => setCategoryHandle(event.target.value)}
                placeholder="auto"
              />
            </Label>
            <Button type="submit" variant="outline">
              <Plus className="h-4 w-4" /> Add
            </Button>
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
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setEditingCategory(category)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={`Edit ${category.name}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => void remove("categories", category.id)}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`Delete ${category.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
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
            <Label
              htmlFor="collection-title"
              className="flex w-44 flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Title</span>
              <Input
                id="collection-title"
                value={collectionTitle}
                onChange={(event) => setCollectionTitle(event.target.value)}
                required
              />
            </Label>
            <Label
              htmlFor="collection-handle"
              className="flex w-36 flex-col items-start gap-1 font-normal"
            >
              <span className="text-muted-foreground">Handle</span>
              <Input
                id="collection-handle"
                value={collectionHandle}
                onChange={(event) => setCollectionHandle(event.target.value)}
                placeholder="auto"
              />
            </Label>
            <Button type="submit" variant="outline">
              <Plus className="h-4 w-4" /> Add
            </Button>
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
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setEditingCollection(collection)}
                      className="text-muted-foreground hover:text-foreground"
                      aria-label={`Edit ${collection.title}`}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => void remove("collections", collection.id)}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`Delete ${collection.title}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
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

      {editingCategory && api ? (
        <CategoryEditDialog
          category={editingCategory}
          onClose={() => setEditingCategory(null)}
          onSaved={mutateCategories}
        />
      ) : null}

      {editingCollection && api ? (
        <CollectionEditDialog
          collection={editingCollection}
          onClose={() => setEditingCollection(null)}
          onSaved={mutateCollections}
        />
      ) : null}
    </div>
  );
}
