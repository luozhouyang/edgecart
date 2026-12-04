import { PluginSlot } from "@/components/storefront/plugin-slot";
import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import { useStorefrontCart } from "@/hooks/use-storefront-cart";
import { formatMoney } from "@/lib/storefront/money";
import { useThemePageData } from "@/lib/storefront/page-data";
import {
  selectInitialProductData,
  selectedProduct,
} from "@/lib/storefront/page-data-select";
import type { ProductVariantDTO } from "@edgecart/contract";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";
import { Link } from "@tanstack/react-router";
import { Check, ChevronLeft, ImageOff, ShoppingBag } from "lucide-react";
import { useMemo, useState } from "react";
import useSWR from "swr";

function variantPrice(
  variant: ProductVariantDTO,
  currencyCode: string
): number | null {
  return (
    variant.calculatedPrice?.calculatedAmount ??
    variant.prices.find(
      (price) =>
        price.currencyCode.toUpperCase() === currencyCode.toUpperCase()
    )?.amount ??
    null
  );
}

export function ProductDetail({ context }: ThemeSectionProps) {
  const handle = context.route.params.handle;
  const initialPage = useThemePageData();
  const initial = selectInitialProductData(initialPage, handle);
  const { config, api, currencyCode, locale } = useStorefront();
  const { addItem } = useStorefrontCart();
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(
    null
  );
  const [quantity, setQuantity] = useState(1);
  const [pending, setPending] = useState(false);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState("");

  const regionId = config.defaultRegion?.id;

  const { data, error: loadError, isLoading } = useSWR(
    ["storefront-product", handle, regionId, locale],
    () =>
      api.products.list({
        handle,
        limit: 1,
        regionId: regionId,
      }),
    {
      revalidateOnFocus: false,
      fallbackData: initial
        ? { products: [initial.product], count: 1, offset: 0, limit: 1 }
        : undefined,
      revalidateOnMount: initial ? false : undefined,
    }
  );

  const product = selectedProduct(initial, data);
  const variants = useMemo(
    () =>
      (product?.variants ?? []).filter(
        (variant) => variant.deletedAt === null
      ),
    [product]
  );
  const selectedVariant =
    variants.find((variant) => variant.id === selectedVariantId) ??
    variants[0] ??
    null;
  const price = selectedVariant
    ? variantPrice(selectedVariant, currencyCode)
    : null;
  const image = product
    ? ([...product.images].sort((a, b) => a.rank - b.rank)[0] ?? null)
    : null;

  async function handleAddToCart() {
    if (!selectedVariant || pending) return;
    setPending(true);
    setError("");
    setAdded(false);
    try {
      await addItem(selectedVariant.id, quantity);
      setAdded(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }

  if (isLoading) {
    return (
      <div className="grid gap-8 lg:grid-cols-2">
        <div className="aspect-square animate-pulse rounded-xl bg-muted" />
        <div className="space-y-4">
          <div className="h-8 w-2/3 animate-pulse rounded bg-muted" />
          <div className="h-5 w-1/3 animate-pulse rounded bg-muted" />
          <div className="h-24 animate-pulse rounded bg-muted" />
        </div>
      </div>
    );
  }

  if (loadError || !product) {
    return (
      <div className="space-y-4 py-16 text-center">
        <p className="text-muted-foreground">This product is not available.</p>
        <Link
          to="/"
          className="inline-flex items-center gap-1 text-sm font-medium underline underline-offset-4"
        >
          <ChevronLeft className="h-4 w-4" />
          Back to products
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <Link
        to="/"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" />
        All products
      </Link>

      <div className="grid gap-8 lg:grid-cols-2">
        <div className="overflow-hidden rounded-xl border bg-muted">
          {image?.url || product.thumbnail ? (
            <img
              src={product.thumbnail ?? image?.url}
              alt={product.title}
              className="aspect-square w-full object-cover"
            />
          ) : (
            <div className="flex aspect-square items-center justify-center text-muted-foreground">
              <ImageOff className="h-12 w-12" />
            </div>
          )}
        </div>

        <div className="space-y-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              {product.title}
            </h1>
            {product.subtitle && (
              <p className="mt-1 text-muted-foreground">{product.subtitle}</p>
            )}
            <p className="mt-3 text-xl font-semibold">
              {price === null ? "Unavailable" : formatMoney(price, currencyCode, locale ?? undefined)}
            </p>
          </div>

          {product.description && (
            <p className="whitespace-pre-line text-sm leading-relaxed text-muted-foreground">
              {product.description}
            </p>
          )}

          {variants.length > 1 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Variant</p>
              <div className="flex flex-wrap gap-2">
                {variants.map((variant) => {
                  const active = variant.id === selectedVariant?.id;
                  return (
                    <button
                      key={variant.id}
                      type="button"
                      onClick={() => setSelectedVariantId(variant.id)}
                      className={
                        active
                          ? "rounded-md border border-foreground bg-foreground px-3 py-1.5 text-sm text-background"
                          : "rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
                      }
                    >
                      {variant.title || variant.sku || "Default"}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center gap-3">
            <label htmlFor="quantity" className="text-sm font-medium">
              Quantity
            </label>
            <input
              id="quantity"
              type="number"
              min={1}
              max={99}
              value={quantity}
              onChange={(event) =>
                setQuantity(
                  Math.max(1, Math.min(99, Number(event.target.value) || 1))
                )
              }
              className="h-9 w-20 rounded-lg border bg-transparent px-2 text-sm"
            />
          </div>

          {error && (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleAddToCart}
              disabled={!selectedVariant || pending || price === null}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {added ? (
                <>
                  <Check className="h-4 w-4" />
                  Added
                </>
              ) : (
                <>
                  <ShoppingBag className="h-4 w-4" />
                  {pending ? "Adding..." : "Add to cart"}
                </>
              )}
            </button>
            <Link
              to="/cart"
              className="text-sm font-medium underline underline-offset-4"
            >
              View cart
            </Link>
          </div>

          <PluginSlot slot="product.detail.sidebar" />
        </div>
      </div>
    </div>
  );
}
