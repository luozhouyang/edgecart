import { useStorefront } from "@/components/storefront/storefront-provider";
import { formatMoney } from "@/lib/storefront/money";
import type { ProductDTO } from "@edgecart/contract";
import { Link } from "@tanstack/react-router";
import { ImageOff } from "lucide-react";

/**
 * Lowest sellable price across variants, in minor units. The storefront
 * context prices variants in the storefront currency, so calculated amounts
 * are preferred and raw prices are only a fallback for variants the pricing
 * engine could not resolve.
 */
export function productPrice(
  product: ProductDTO,
  currencyCode: string
): number | null {
  const amounts = product.variants
    .map(
      (variant) =>
        variant.calculatedPrice?.calculatedAmount ??
        variant.prices.find(
          (price) =>
            price.currencyCode.toUpperCase() === currencyCode.toUpperCase()
        )?.amount
    )
    .filter((amount): amount is number => typeof amount === "number");
  if (amounts.length === 0) {
    return null;
  }
  return Math.min(...amounts);
}

export function ProductCard({ product }: { product: ProductDTO }) {
  const { currencyCode, locale } = useStorefront();
  const price = productPrice(product, currencyCode);
  const image = [...product.images].sort((a, b) => a.rank - b.rank)[0] ?? null;

  return (
    <Link
      to="/products/$handle"
      params={{ handle: product.handle }}
      className="group flex flex-col overflow-hidden rounded-xl border bg-card transition-shadow hover:shadow-md"
    >
      <div className="aspect-square overflow-hidden bg-muted">
        {image?.url || product.thumbnail ? (
          <img
            src={product.thumbnail ?? image?.url}
            alt={product.title}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            loading="lazy"
          />
        ) : (
          <div className="flex h-full items-center justify-center text-muted-foreground">
            <ImageOff className="h-8 w-8" />
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-4">
        <h3 className="line-clamp-2 font-medium">{product.title}</h3>
        {product.subtitle && (
          <p className="line-clamp-1 text-sm text-muted-foreground">
            {product.subtitle}
          </p>
        )}
        <div className="mt-auto pt-2 text-sm font-semibold">
          {price === null
            ? "Unavailable"
            : formatMoney(price, currencyCode, locale ?? undefined)}
        </div>
      </div>
    </Link>
  );
}
