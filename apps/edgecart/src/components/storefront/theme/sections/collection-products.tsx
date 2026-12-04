import { ProductCard } from "@/components/storefront/product-card";
import { useStorefront } from "@/components/storefront/storefront-provider";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, PackageSearch } from "lucide-react";
import useSWR from "swr";

export function CollectionProducts({ context }: ThemeSectionProps) {
  const handle = context.route.params.handle;
  const isCategory = context.pageType === "category";
  const { config, api, locale } = useStorefront();
  const regionId = config.defaultRegion?.id;

  const { data: collectionData } = useSWR(
    isCategory ? null : ["storefront-collections", locale],
    () => api.collections.list({ limit: 100 }),
    { revalidateOnFocus: false }
  );
  const { data: categoryData } = useSWR(
    isCategory ? ["storefront-categories", locale] : null,
    () => api.categories.list({ limit: 100 }),
    { revalidateOnFocus: false }
  );

  const collection = isCategory
    ? null
    : collectionData?.collections.find((entry) => entry.handle === handle) ??
      null;
  const category = isCategory
    ? categoryData?.categories.find((entry) => entry.handle === handle) ?? null
    : null;
  const taxonomyId = category?.id ?? collection?.id ?? null;
  const title = category?.name ?? collection?.title ?? handle;
  const description = category?.description;

  const { data, error, isLoading } = useSWR(
    taxonomyId
      ? [
          isCategory
            ? "storefront-category-products"
            : "storefront-collection-products",
          taxonomyId,
          regionId,
          locale,
        ]
      : null,
    () =>
      api.products.list({
        limit: 48,
        offset: 0,
        regionId: regionId,
        ...(isCategory
          ? { categoryId: taxonomyId! }
          : { collectionId: taxonomyId! }),
      }),
    { revalidateOnFocus: false }
  );

  const taxonomyLabel = isCategory ? "category" : "collection";

  return (
    <div className="space-y-6">
      <Link
        to="/"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> All products
      </Link>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && (
          <p className="mt-1 max-w-2xl text-muted-foreground">{description}</p>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          Could not load this {taxonomyLabel}.
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className="h-72 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      ) : !data || data.products.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-16 text-muted-foreground">
          <PackageSearch className="h-8 w-8" />
          <p className="text-sm">
            No products in this {taxonomyLabel} yet.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {data.products.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>
      )}
    </div>
  );
}
