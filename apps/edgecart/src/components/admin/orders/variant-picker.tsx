import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import type {
  ProductListResponse,
  ProductVariantDTO,
} from "@edgecart/contract";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Loader2, Plus, Search } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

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
  const { api, storeId } = useAdminApi();
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query);
  const [variantId, setVariantId] = useState("");
  const [busyVariantId, setBusyVariantId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const idPrefix = useId();

  const { data, error: searchError, isLoading } = useQuery<ProductListResponse>(
    {
      queryKey: ["admin-variant-search", storeId ?? "none", debouncedQuery.trim()],
      queryFn: () =>
        api!.products.list({
          q: debouncedQuery.trim(),
          limit: 10,
          fields:
            "id,title,variants.id,variants.title,variants.sku,variants.calculatedPrice,variants.prices",
        }),
      enabled: Boolean(storeId && api && debouncedQuery.trim()),
      placeholderData: keepPreviousData,
    }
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
    <Card className="gap-3 p-4">
      <div className="flex items-center gap-2">
        <Search className="h-4 w-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold">Add a product</h2>
      </div>

      <div className="flex flex-col gap-1 text-sm">
        <Label
          htmlFor={`${idPrefix}-search`}
          className="font-normal text-muted-foreground"
        >
          Search products
        </Label>
        <Input
          id={`${idPrefix}-search`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search by title or handle"
          disabled={disabled}
        />
      </div>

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
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void add(variant.id)}
                      disabled={disabled || busyVariantId !== null}
                      className="px-2 text-xs"
                    >
                      {busyVariantId === variant.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Plus className="h-3 w-3" />
                      )}
                      Add
                    </Button>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
      )}

      <form onSubmit={addById} className="flex flex-wrap items-end gap-2">
        <div className="flex flex-1 flex-col gap-1 text-sm">
          <Label
            htmlFor={`${idPrefix}-variant-id`}
            className="font-normal text-muted-foreground"
          >
            Variant id
          </Label>
          <Input
            id={`${idPrefix}-variant-id`}
            value={variantId}
            onChange={(event) => setVariantId(event.target.value)}
            placeholder="var_…"
            disabled={disabled}
            className="min-w-56"
          />
        </div>
        <Button
          type="submit"
          variant="outline"
          disabled={disabled || busyVariantId !== null}
        >
          {busyVariantId !== null && busyVariantId === variantId.trim() && (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          )}
          Add by id
        </Button>
      </form>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </Card>
  );
}
