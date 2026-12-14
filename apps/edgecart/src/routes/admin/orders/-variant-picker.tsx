import { useAdminRequest } from "@/hooks/use-admin-request";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import type {
  ProductListResponse,
  ProductVariantDTO,
} from "@edgecart/contract";
import { Loader2, Plus, Search } from "lucide-react";
import { useState, type FormEvent } from "react";
import useSWR from "swr";

function variantAmount(
  variant: ProductVariantDTO,
  currencyCode: string
): number {
  return (
    variant.calculatedPrice?.calculatedAmount ??
    variant.prices.find(
      (price) =>
        price.currencyCode.toUpperCase() === currencyCode.toUpperCase()
    )?.amount ??
    0
  );
}

/**
 * Product-title search plus a raw variant-id escape hatch. The admin product
 * list is the only variant lookup surface, and it already supports full-text
 * search and sparse fields.
 */
export function VariantPicker({
  currencyCode,
  disabled,
  onAdd,
}: {
  currencyCode: string;
  disabled?: boolean;
  onAdd: (variantId: string) => Promise<unknown>;
}) {
  const { request, storeId } = useAdminRequest();
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query);
  const [variantId, setVariantId] = useState("");
  const [busyVariantId, setBusyVariantId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data, error: searchError, isLoading } = useSWR<ProductListResponse>(
    storeId && request && debouncedQuery.trim()
      ? ["admin-variant-search", storeId, debouncedQuery.trim()]
      : null,
    () =>
      request!<ProductListResponse>(
        `/products?q=${encodeURIComponent(debouncedQuery.trim())}&limit=10&fields=id,title,variants.id,variants.title,variants.sku,variants.calculatedPrice,variants.prices`
      ),
    { revalidateOnFocus: false, keepPreviousData: true }
  );

  async function add(id: string): Promise<boolean> {
    const trimmed = id.trim();
    if (!trimmed) {
      setError("Enter a variant id.");
      return false;
    }
    setBusyVariantId(trimmed);
    setError(null);
    try {
      await onAdd(trimmed);
      setVariantId("");
      return true;
    } catch (cause) {
      setError(adminErrorMessage(cause));
      return false;
    } finally {
      setBusyVariantId(null);
    }
  }

  async function addById(event: FormEvent) {
    event.preventDefault();
    await add(variantId);
  }

  const products = data?.products ?? [];

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <Search className="h-4 w-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold">Add a product</h2>
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">Search products</span>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by title or handle"
          disabled={disabled}
          className="h-8 rounded-md border bg-transparent px-2 disabled:opacity-40"
        />
      </label>

      {query.trim() && (
        <div className="rounded-md border">
          {isLoading ? (
            <p className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Searching…
            </p>
          ) : searchError ? (
            <p className="p-3 text-sm text-destructive">
              {adminErrorMessage(searchError)}
            </p>
          ) : products.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">
              No products match this search. Use a variant id below.
            </p>
          ) : (
            <ul className="divide-y">
              {products.flatMap((product) =>
                product.variants.map((variant) => (
                  <li
                    key={variant.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {product.title}
                        {variant.title ? ` · ${variant.title}` : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {variant.sku ? `SKU ${variant.sku} · ` : ""}
                        {formatMoney(
                          variantAmount(variant, currencyCode),
                          currencyCode
                        )}
                        {" · "}
                        {variant.id}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void add(variant.id)}
                      disabled={disabled || busyVariantId !== null}
                      className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs disabled:opacity-40"
                    >
                      {busyVariantId === variant.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Plus className="h-3 w-3" />
                      )}
                      Add
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}

      <form onSubmit={addById} className="flex flex-wrap items-end gap-2">
        <label className="flex flex-1 flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Variant id</span>
          <input
            value={variantId}
            onChange={(event) => setVariantId(event.target.value)}
            placeholder="var_…"
            disabled={disabled}
            className="h-8 min-w-56 rounded-md border bg-transparent px-2 disabled:opacity-40"
          />
        </label>
        <button
          type="submit"
          disabled={disabled || busyVariantId !== null}
          className="inline-flex h-8 items-center gap-1 rounded-md border px-3 text-sm disabled:opacity-40"
        >
          {busyVariantId !== null && busyVariantId === variantId.trim() && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          )}
          Add by id
        </button>
      </form>

      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
