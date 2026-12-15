import { LoadMoreButton } from "@/components/admin/load-more-button";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { PRODUCT_STATUSES } from "@edgecart/contract";
import { useAdminProduct } from "@/hooks/use-admin-products";
import { useLoadMoreList } from "@/hooks/use-load-more-list";
import { useCurrentStore } from "@/hooks/use-stores";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { adminErrorMessage, uploadAdminImage } from "@/lib/admin/api";
import { isProductStatus } from "@/lib/product-status";
import { formatMoney } from "@/lib/storefront/money";
import type { InventoryItemDTO, ProductCategoryDTO, ProductCollectionDTO, ProductDTO, ProductStatus } from "@edgecart/contract";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ImagePlus, Loader2, Plus, Trash2 } from "lucide-react";
import { Fragment, useEffect, useState, type FormEvent } from "react";

export const Route = createFileRoute("/admin/products/$id")({
  head: () => ({ meta: [{ title: "Product — EdgeCart" }] }),
  component: ProductEditorPage,
});

const PICKER_PAGE_SIZE = 100;

interface ProductFormState {
  title: string;
  subtitle: string;
  description: string;
  handle: string;
  status: ProductStatus;
  isGiftcard: boolean;
  thumbnail: string;
  tags: string;
  collectionId: string;
  categoryIds: string[];
}

function formFromProduct(product: ProductDTO): ProductFormState {
  return {
    title: product.title,
    subtitle: product.subtitle ?? "",
    description: product.description ?? "",
    handle: product.handle,
    status: product.status,
    isGiftcard: product.isGiftcard,
    thumbnail: product.thumbnail ?? "",
    tags: product.tags.map((tag) => tag.value).join(", "),
    collectionId: product.collectionId ?? "",
    categoryIds: product.categories.map((category) => category.id),
  };
}

function ProductEditorPage() {
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const { currentStore, currentStoreId } = useCurrentStore();
  const { request, api } = useAdminRequest();
  const { product, error, isLoading, mutate } = useAdminProduct(id);
  const [form, setForm] = useState<ProductFormState | null>(null);
  const [images, setImages] = useState<{ url: string; rank: number }[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [variantTitle, setVariantTitle] = useState("Default");
  const [variantSku, setVariantSku] = useState("");
  const [variantPrice, setVariantPrice] = useState("");
  const [variantCurrency, setVariantCurrency] = useState("usd");
  const [addingVariant, setAddingVariant] = useState(false);
  const [priceVariantId, setPriceVariantId] = useState("");
  const [newPriceAmount, setNewPriceAmount] = useState("");
  const [newPriceCurrency, setNewPriceCurrency] = useState("usd");
  const [linkVariantId, setLinkVariantId] = useState("");
  const [linkInventoryItemId, setLinkInventoryItemId] = useState("");
  const [linkQuantity, setLinkQuantity] = useState("1");
  const [savingPrice, setSavingPrice] = useState(false);
  const [linkingInventory, setLinkingInventory] = useState(false);
  const [expandedVariantId, setExpandedVariantId] = useState<string | null>(
    null
  );
  const [variantMetafieldDirty, setVariantMetafieldDirty] = useState<
    Record<string, boolean>
  >({});
  const [variantMetafieldSaving, setVariantMetafieldSaving] = useState<
    Record<string, boolean>
  >({});
  const [variantMetafieldError, setVariantMetafieldError] = useState<
    string | null
  >(null);
  const [metafieldDirty, setMetafieldDirty] = useState(false);

  useUnsavedChangesGuard({
    dirty:
      metafieldDirty ||
      Object.values(variantMetafieldDirty).some(Boolean),
    message:
      "Discard unsaved metafield changes and leave the product editor?",
  });

  // Prices created without an explicit currency must use the store's default,
  // otherwise a non-USD storefront cannot resolve them.
  const storeCurrency =
    currentStore?.supportedCurrencies?.find((entry) => entry.isDefault)
      ?.currencyCode ??
    currentStore?.supportedCurrencies?.[0]?.currencyCode ??
    null;

  useEffect(() => {
    if (!storeCurrency) return;
    setVariantCurrency(storeCurrency);
    setNewPriceCurrency(storeCurrency);
  }, [storeCurrency]);

  const categoryList = useLoadMoreList<ProductCategoryDTO>({
    key: currentStoreId ? ["admin-product-categories", currentStoreId] : null,
    pageSize: PICKER_PAGE_SIZE,
    fetchPage: async (offset, limit) => {
      if (!request) return { items: [], count: 0 };
      const body = await request<{
        categories: ProductCategoryDTO[];
        count: number;
      }>(`/categories?limit=${limit}&offset=${offset}`);
      return { items: body.categories, count: body.count };
    },
  });
  const collectionList = useLoadMoreList<ProductCollectionDTO>({
    key: currentStoreId ? ["admin-product-collections", currentStoreId] : null,
    pageSize: PICKER_PAGE_SIZE,
    fetchPage: async (offset, limit) => {
      if (!request) return { items: [], count: 0 };
      const body = await request<{
        collections: ProductCollectionDTO[];
        count: number;
      }>(`/collections?limit=${limit}&offset=${offset}`);
      return { items: body.collections, count: body.count };
    },
  });
  const inventoryList = useLoadMoreList<InventoryItemDTO>({
    key: currentStoreId ? ["admin-product-inventory-items", currentStoreId] : null,
    pageSize: PICKER_PAGE_SIZE,
    fetchPage: async (offset, limit) => {
      if (!request) return { items: [], count: 0 };
      const body = await request<{
        inventoryItems: InventoryItemDTO[];
        count: number;
      }>(`/inventory-items?limit=${limit}&offset=${offset}`);
      return { items: body.inventoryItems, count: body.count };
    },
  });

  useEffect(() => {
    if (!product) return;
    setForm(formFromProduct(product));
    setImages(product.images.map(({ url, rank }) => ({ url, rank })));
  }, [product?.id, product?.updatedAt]);

  if (!currentStoreId || !api) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to edit its products.
      </div>
    );
  }

  const productApi = api.products;

  if (isLoading) {
    return <div className="p-8 text-sm text-muted-foreground">Loading…</div>;
  }

  if (error || !product) {
    return (
      <div className="space-y-4 p-8">
        <Link
          to="/admin/products"
          className="inline-flex items-center gap-2 text-sm underline-offset-4 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> Back to products
        </Link>
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {adminErrorMessage(error) || "Product not found"}
        </div>
      </div>
    );
  }

  // The product arrived before the effect populated the editable form.
  if (!form) {
    return <div className="p-8 text-sm text-muted-foreground">Loading…</div>;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setMessage(null);
    setFormError(null);
    try {
      await productApi.update(id, {
        title: form.title,
        subtitle: form.subtitle || null,
        description: form.description || null,
        handle: form.handle,
        status: form.status,
        isGiftcard: form.isGiftcard,
        thumbnail: form.thumbnail || null,
        tags: form.tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        categoryIds: form.categoryIds,
        collectionId: form.collectionId || null,
        images: images.map((image, index) => ({
          url: image.url,
          rank: index,
        })),
      });
      await mutate();
      setMessage("Product saved.");
    } catch (cause) {
      setFormError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  async function upload(file: File) {
    if (!currentStoreId) return;
    setUploading(true);
    setFormError(null);
    try {
      const uploaded = await uploadAdminImage(currentStoreId, file);
      setImages((current) => [
        ...current,
        { url: uploaded.url, rank: current.length },
      ]);
      setForm((current) =>
        current
          ? {
              ...current,
              thumbnail: current.thumbnail || uploaded.url,
            }
          : current
      );
      setMessage("Image uploaded. Save the product to keep it.");
    } catch (cause) {
      setFormError(adminErrorMessage(cause));
    } finally {
      setUploading(false);
    }
  }

  async function addVariant(event: FormEvent) {
    event.preventDefault();
    if (!variantTitle.trim()) return;
    const amount = variantPrice.trim() ? Number(variantPrice) : null;
    if (amount !== null && (!Number.isInteger(amount) || amount < 0)) {
      setFormError("Price must be a whole number in minor units.");
      return;
    }
    setAddingVariant(true);
    setFormError(null);
    try {
      const created = await productApi.variants.create(id, {
        title: variantTitle.trim(),
        ...(variantSku.trim() ? { sku: variantSku.trim() } : {}),
      });
      if (amount !== null) {
        try {
          await request!(
            `/products/${id}/variants/${created.id}/prices`,
            {
              body: {
                currencyCode:
                  variantCurrency.trim().toLowerCase() ||
                  storeCurrency ||
                  "usd",
                amount,
              },
            }
          );
        } catch (cause) {
          // The variant already exists; refresh so it is visible and the
          // next attempt does not create a duplicate.
          setVariantSku("");
          setVariantPrice("");
          await mutate();
          setFormError(
            `Variant added, but its price failed: ${adminErrorMessage(cause)}`
          );
          return;
        }
      }
      setVariantSku("");
      setVariantPrice("");
      await mutate();
      setMessage("Variant added.");
    } catch (cause) {
      setFormError(adminErrorMessage(cause));
    } finally {
      setAddingVariant(false);
    }
  }

  async function addPrice(event: FormEvent) {
    event.preventDefault();
    const variantId = priceVariantId || product?.variants[0]?.id;
    if (!variantId) return;
    const amount = Number(newPriceAmount);
    if (!Number.isInteger(amount) || amount < 0) {
      setFormError("Price must be a non-negative integer in minor units.");
      return;
    }
    setSavingPrice(true);
    setFormError(null);
    try {
      await request!(`/products/${id}/variants/${variantId}/prices`, {
        body: {
          currencyCode: newPriceCurrency.trim().toLowerCase() || storeCurrency || "usd",
          amount,
        },
      });
      setNewPriceAmount("");
      await mutate();
      setMessage("Price added.");
    } catch (cause) {
      setFormError(adminErrorMessage(cause));
    } finally {
      setSavingPrice(false);
    }
  }

  async function linkInventory(event: FormEvent) {
    event.preventDefault();
    const variantId = linkVariantId || product?.variants[0]?.id;
    if (!variantId || !linkInventoryItemId) return;
    const requiredQuantity = Number(linkQuantity);
    if (!Number.isInteger(requiredQuantity) || requiredQuantity < 1) {
      setFormError("Required quantity must be a positive integer.");
      return;
    }
    setLinkingInventory(true);
    setFormError(null);
    try {
      await request!(
        `/products/${id}/variants/${variantId}/inventory-items`,
        {
          body: {
            inventoryItemId: linkInventoryItemId,
            requiredQuantity: requiredQuantity,
          },
        }
      );
      setLinkInventoryItemId("");
      await mutate();
      await inventoryList.refresh();
      setMessage("Inventory item linked.");
    } catch (cause) {
      setFormError(adminErrorMessage(cause));
    } finally {
      setLinkingInventory(false);
    }
  }

  function toggleVariantMetafields(variantId: string) {
    const current = expandedVariantId;
    if (current === variantId) {
      if (variantMetafieldSaving[variantId]) {
        setVariantMetafieldError(
          "Metafield changes are still saving. Wait for them to finish before collapsing."
        );
        return;
      }
      if (
        variantMetafieldDirty[variantId] &&
        !window.confirm(
          "Discard unsaved metafield changes for this variant?"
        )
      ) {
        return;
      }
      setVariantMetafieldError(null);
      setVariantMetafieldDirty((dirtyState) => {
        if (!(variantId in dirtyState)) {
          return dirtyState;
        }
        const next = { ...dirtyState };
        delete next[variantId];
        return next;
      });
      setExpandedVariantId(null);
      return;
    }
    if (current) {
      if (variantMetafieldSaving[current]) {
        setVariantMetafieldError(
          "Metafield changes are still saving. Wait for them to finish before switching variants."
        );
        return;
      }
      if (
        variantMetafieldDirty[current] &&
        !window.confirm(
          "Discard unsaved metafield changes for the current variant?"
        )
      ) {
        return;
      }
      setVariantMetafieldDirty((dirtyState) => {
        if (!(current in dirtyState)) {
          return dirtyState;
        }
        const next = { ...dirtyState };
        delete next[current];
        return next;
      });
    }
    setVariantMetafieldError(null);
    setExpandedVariantId(variantId);
  }

  async function removeVariant(variantId: string) {
    if (!window.confirm("Delete this variant?")) return;
    setFormError(null);
    try {
      await productApi.variants.delete(id, variantId);
      await mutate();
    } catch (cause) {
      setFormError(adminErrorMessage(cause));
    }
  }

  async function removeProduct() {
    if (!window.confirm("Delete this product? This is a soft delete.")) return;
    try {
      await productApi.delete(id);
      navigate({ to: "/admin/products", ignoreBlocker: true });
    } catch (cause) {
      setFormError(adminErrorMessage(cause));
    }
  }

  return (
    <div className="space-y-6 p-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <Link
            to="/admin/products"
            className="inline-flex items-center gap-2 text-sm text-muted-foreground underline-offset-4 hover:underline"
          >
            <ArrowLeft className="h-4 w-4" /> Products
          </Link>
          <h1 className="mt-2 text-2xl font-bold">{product.title}</h1>
          <p className="text-sm text-muted-foreground">/{product.handle}</p>
        </div>
        <button
          type="button"
          onClick={removeProduct}
          className="inline-flex items-center gap-2 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive hover:bg-destructive/5"
        >
          <Trash2 className="h-4 w-4" /> Delete
        </button>
      </div>

      {(formError || message) && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            formError
              ? "border-destructive/30 bg-destructive/5 text-destructive"
              : "border-emerald-500/30 bg-emerald-500/5 text-emerald-700"
          }`}
        >
          {formError ?? message}
        </div>
      )}

      <form onSubmit={save} className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-4 rounded-lg border bg-card p-5 xl:col-span-2">
          <h2 className="text-base font-semibold">Details</h2>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Title</span>
              <input
                value={form.title}
                onChange={(event) =>
                  setForm({ ...form, title: event.target.value })
                }
                required
                className="h-9 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Handle</span>
              <input
                value={form.handle}
                onChange={(event) =>
                  setForm({ ...form, handle: event.target.value })
                }
                className="h-9 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Subtitle</span>
              <input
                value={form.subtitle}
                onChange={(event) =>
                  setForm({ ...form, subtitle: event.target.value })
                }
                className="h-9 rounded-md border bg-transparent px-2"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Status</span>
              <select
                value={form.status}
                onChange={(event) => {
                  const value = event.target.value;
                  if (isProductStatus(value)) {
                    setForm({ ...form, status: value });
                  }
                }}
                className="h-9 rounded-md border bg-transparent px-2"
              >
                {PRODUCT_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-start gap-2 rounded-md border p-3 text-sm md:col-span-2">
              <input
                type="checkbox"
                checked={form.isGiftcard}
                onChange={(event) =>
                  setForm({ ...form, isGiftcard: event.target.checked })
                }
                className="mt-0.5"
              />
              <span>
                <span className="block font-medium">Gift card product</span>
                <span className="block text-xs text-muted-foreground">
                  Each purchased unit is issued as a redeemable gift card after
                  payment. Keep at least one active price per variant.
                </span>
              </span>
            </label>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Description</span>
            <textarea
              value={form.description}
              onChange={(event) =>
                setForm({ ...form, description: event.target.value })
              }
              rows={6}
              className="rounded-md border bg-transparent px-2 py-2"
            />
          </label>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">
                Tags (comma separated)
              </span>
              <input
                value={form.tags}
                onChange={(event) =>
                  setForm({ ...form, tags: event.target.value })
                }
                className="h-9 rounded-md border bg-transparent px-2"
              />
            </label>
            <div className="flex flex-col gap-1 text-sm">
              <label className="flex flex-col gap-1">
                <span className="text-muted-foreground">Collection</span>
                <select
                  value={form.collectionId}
                  onChange={(event) =>
                    setForm({ ...form, collectionId: event.target.value })
                  }
                  className="h-9 rounded-md border bg-transparent px-2"
                >
                  <option value="">None</option>
                  {collectionList.items.map((collection) => (
                    <option key={collection.id} value={collection.id}>
                      {collection.title}
                    </option>
                  ))}
                </select>
              </label>
              <LoadMoreButton
                count={collectionList.count}
                loaded={collectionList.items.length}
                loading={collectionList.isLoadingMore}
                onLoadMore={collectionList.loadMore}
                label="collections"
              />
            </div>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm text-muted-foreground">
              Categories
            </legend>
            <div className="flex flex-wrap gap-3">
              {categoryList.items.length === 0 ? (
                <span className="text-sm text-muted-foreground">
                  No categories yet.
                </span>
              ) : (
                categoryList.items.map((category) => (
                  <label
                    key={category.id}
                    className="flex items-center gap-1.5 text-sm"
                  >
                    <input
                      type="checkbox"
                      checked={form.categoryIds.includes(category.id)}
                      onChange={(event) =>
                        setForm({
                          ...form,
                          categoryIds: event.target.checked
                            ? [...form.categoryIds, category.id]
                            : form.categoryIds.filter(
                                (id) => id !== category.id
                              ),
                        })
                      }
                    />
                    {category.name}
                  </label>
                ))
              )}
            </div>
            <LoadMoreButton
              count={categoryList.count}
              loaded={categoryList.items.length}
              loading={categoryList.isLoadingMore}
              onLoadMore={categoryList.loadMore}
              label="categories"
            />
          </fieldset>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-foreground px-4 text-sm font-medium text-background disabled:opacity-50"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving ? "Saving…" : "Save product"}
            </button>
          </div>
        </div>

        <div className="space-y-4 rounded-lg border bg-card p-5">
          <h2 className="text-base font-semibold">Images</h2>
          {form.thumbnail ? (
            <img
              src={form.thumbnail}
              alt=""
              className="aspect-square w-full rounded-md border object-cover"
            />
          ) : (
            <div className="flex aspect-square w-full items-center justify-center rounded-md border border-dashed text-muted-foreground">
              <ImagePlus className="h-6 w-6" />
            </div>
          )}
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm hover:bg-muted">
            {uploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <ImagePlus className="h-4 w-4" />
            )}
            {uploading ? "Uploading…" : "Upload image"}
            <input
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
                event.target.value = "";
              }}
            />
          </label>
          {images.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {images.map((image, index) => (
                <div
                  key={`${image.url}-${index}`}
                  className="group relative overflow-hidden rounded-md border"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setForm((current) =>
                        current
                          ? { ...current, thumbnail: image.url }
                          : current
                      )
                    }
                    title="Use as thumbnail"
                    className="block w-full"
                  >
                    <img
                      src={image.url}
                      alt=""
                      className="aspect-square w-full object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImages((current) =>
                        current.filter(
                          (_, position) => position !== index
                        )
                      );
                      setForm((current) =>
                        current && current.thumbnail === image.url
                          ? { ...current, thumbnail: "" }
                          : current
                      );
                    }}
                    title="Remove image"
                    className="absolute right-1 top-1 rounded bg-black/60 p-1 text-white"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </form>

      <div className="space-y-4 rounded-lg border bg-card p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">Variants</h2>
          <span className="text-xs text-muted-foreground">
            {product.variants.length} variant
            {product.variants.length === 1 ? "" : "s"}
          </span>
        </div>

        {variantMetafieldError ? (
          <p role="alert" className="text-sm text-destructive">
            {variantMetafieldError}
          </p>
        ) : null}

        {product.variants.length === 0 ? (
          <p className="text-sm text-muted-foreground">No variants yet.</p>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Variant</th>
                  <th className="px-3 py-2">SKU</th>
                  <th className="px-3 py-2">Prices</th>
                  <th className="px-3 py-2">Stock</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {product.variants.map((variant) => (
                  <Fragment key={variant.id}>
                    <tr>
                      <td className="px-3 py-2 font-medium">{variant.title}</td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {variant.sku ?? "—"}
                      </td>
                      <td className="px-3 py-2">
                        {variant.prices.length === 0
                          ? "—"
                          : variant.prices
                              .map((price) =>
                                formatMoney(price.amount, price.currencyCode)
                              )
                              .join(", ")}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {variant.inventoryQuantity ?? "∞"}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <span className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() =>
                              toggleVariantMetafields(variant.id)
                            }
                            aria-expanded={expandedVariantId === variant.id}
                            className="text-muted-foreground hover:text-foreground"
                          >
                            Metafields
                          </button>
                          <button
                            type="button"
                            onClick={() => removeVariant(variant.id)}
                            className="text-destructive hover:underline"
                          >
                            Delete
                          </button>
                        </span>
                      </td>
                    </tr>
                    {expandedVariantId === variant.id ? (
                      <tr>
                        <td colSpan={5} className="bg-muted/20 p-4">
                          <MetafieldsEditor
                            ownerType="product_variant"
                            ownerId={variant.id}
                            onDirtyChange={(dirty) =>
                              setVariantMetafieldDirty((current) =>
                                current[variant.id] === dirty
                                  ? current
                                  : { ...current, [variant.id]: dirty }
                              )
                            }
                            onSavingChange={(saving) =>
                              setVariantMetafieldSaving((current) =>
                                current[variant.id] === saving
                                  ? current
                                  : { ...current, [variant.id]: saving }
                              )
                            }
                          />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <form
          onSubmit={addVariant}
          className="flex flex-wrap items-end gap-3 border-t pt-4"
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Title</span>
            <input
              value={variantTitle}
              onChange={(event) => setVariantTitle(event.target.value)}
              required
              className="h-8 w-40 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">SKU</span>
            <input
              value={variantSku}
              onChange={(event) => setVariantSku(event.target.value)}
              className="h-8 w-36 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Price (minor units)</span>
            <input
              value={variantPrice}
              onChange={(event) => setVariantPrice(event.target.value)}
              inputMode="numeric"
              className="h-8 w-32 rounded-md border bg-transparent px-2"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-muted-foreground">Currency</span>
            <input
              value={variantCurrency}
              onChange={(event) => setVariantCurrency(event.target.value)}
              className="h-8 w-20 rounded-md border bg-transparent px-2"
            />
          </label>
          <button
            type="submit"
            disabled={addingVariant}
            className="inline-flex h-8 items-center gap-2 rounded-md border px-3 text-sm font-medium disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {addingVariant ? "Adding…" : "Add variant"}
          </button>
        </form>

        <div className="grid gap-6 border-t pt-4 md:grid-cols-2">
          <form onSubmit={addPrice} className="space-y-2">
            <h3 className="text-sm font-medium">Add price</h3>
            <select
              value={priceVariantId}
              onChange={(event) => setPriceVariantId(event.target.value)}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            >
              <option value="">First variant</option>
              {product.variants.map((variant) => (
                <option key={variant.id} value={variant.id}>
                  {variant.title}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <input
                value={newPriceAmount}
                onChange={(event) => setNewPriceAmount(event.target.value)}
                inputMode="numeric"
                placeholder="Amount (minor units)"
                className="h-8 flex-1 rounded-md border bg-transparent px-2 text-sm"
              />
              <input
                value={newPriceCurrency}
                onChange={(event) => setNewPriceCurrency(event.target.value)}
                className="h-8 w-20 rounded-md border bg-transparent px-2 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={savingPrice}
              className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm disabled:opacity-50"
            >
              {savingPrice ? "Adding…" : "Add price"}
            </button>
          </form>

          <form onSubmit={linkInventory} className="space-y-2">
            <h3 className="text-sm font-medium">Link inventory item</h3>
            <select
              value={linkVariantId}
              onChange={(event) => setLinkVariantId(event.target.value)}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            >
              <option value="">First variant</option>
              {product.variants.map((variant) => (
                <option key={variant.id} value={variant.id}>
                  {variant.title}
                </option>
              ))}
            </select>
            <select
              value={linkInventoryItemId}
              onChange={(event) => setLinkInventoryItemId(event.target.value)}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
            >
              <option value="">Select inventory item</option>
              {inventoryList.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title ?? item.sku ?? item.id}
                </option>
              ))}
            </select>
            <LoadMoreButton
              count={inventoryList.count}
              loaded={inventoryList.items.length}
              loading={inventoryList.isLoadingMore}
              onLoadMore={inventoryList.loadMore}
              label="inventory items"
            />
            <div className="flex gap-2">
              <input
                value={linkQuantity}
                onChange={(event) => setLinkQuantity(event.target.value)}
                inputMode="numeric"
                className="h-8 w-24 rounded-md border bg-transparent px-2 text-sm"
              />
              <button
                type="submit"
                disabled={linkingInventory || !linkInventoryItemId}
                className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm disabled:opacity-50"
              >
                {linkingInventory ? "Linking…" : "Link inventory"}
              </button>
            </div>
          </form>
        </div>
      </div>

      <MetafieldsEditor
        ownerType="product"
        ownerId={product.id}
        onDirtyChange={setMetafieldDirty}
      />
    </div>
  );
}
