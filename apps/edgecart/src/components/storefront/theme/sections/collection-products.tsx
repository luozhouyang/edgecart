import { ProductCard } from "@/components/storefront/product-card";
import { useStorefront } from "@/components/storefront/storefront-provider";
import { useThemePageData } from "@/lib/storefront/page-data";
import {
  selectInitialTaxonomyPage,
  selectedProducts,
} from "@/lib/storefront/page-data-select";
import { DEFAULT_SECTION_PAGE_SIZE } from "@/lib/theme/page-size";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, PackageSearch } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";

export function CollectionProducts({ context }: ThemeSectionProps) {
  const handle = context.route.params.handle;
  const isCategory = context.pageType === "category";
  const { config, api, locale } = useStorefront();
  const regionId = config.defaultRegion?.id;
  const [page, setPage] = useState(0);
  useEffect(() => {
    setPage(0);
  }, [handle, isCategory]);
  const initialPage = useThemePageData();
  const taxonomyData = selectInitialTaxonomyPage(
    initialPage,
    0,
    isCategory ? "category" : "collection",
    handle
  );
  const initial = selectInitialTaxonomyPage(
    initialPage,
    page,
    isCategory ? "category" : "collection",
    handle
  );

  const { data: collectionData } = useSWR(
    taxonomyData || isCategory ? null : ["storefront-collections", locale],
    () => api.collections.list({ limit: 100 }),
    { revalidateOnFocus: false }
  );
  const { data: categoryData } = useSWR(
    taxonomyData || !isCategory ? null : ["storefront-categories", locale],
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
  const taxonomyId =
    taxonomyData?.taxonomyId ?? category?.id ?? collection?.id ?? null;
  const title =
    taxonomyData?.title ?? category?.name ?? collection?.title ?? handle;
  const description =
    taxonomyData?.description ?? category?.description ?? null;

  const {
    data,
    error,
    isLoading: isLoadingProducts,
  } = useSWR(
    initial
      ? null
      : taxonomyId
        ? [
            isCategory
              ? "storefront-category-products"
              : "storefront-collection-products",
            taxonomyId,
            regionId,
            locale,
            page,
          ]
        : null,
    () =>
      api.products.list({
        limit: DEFAULT_SECTION_PAGE_SIZE,
        offset: page * DEFAULT_SECTION_PAGE_SIZE,
        regionId: regionId,
        ...(isCategory
          ? { categoryId: taxonomyId! }
          : { collectionId: taxonomyId! }),
      }),
    { revalidateOnFocus: false }
  );

  const products = selectedProducts(initial, data);
  const count = initial?.productCount ?? data?.count ?? 0;
  const totalPages = Math.ceil(count / DEFAULT_SECTION_PAGE_SIZE);
  const isLoading = !initial && isLoadingProducts;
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
      ) : products.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-16 text-muted-foreground">
          <PackageSearch className="h-8 w-8" />
          <p className="text-sm">No products in this {taxonomyLabel} yet.</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {products.map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>
      )}

      {!isLoading && !error && totalPages > 1 && (
        <div className="flex items-center justify-center gap-3 text-sm">
          <button
            type="button"
            onClick={() => setPage((current) => Math.max(0, current - 1))}
            disabled={page === 0}
            className="rounded-md border px-3 py-1.5 disabled:opacity-40"
          >
            Previous
          </button>
          <span className="text-muted-foreground">
            Page {page + 1} of {totalPages}
          </span>
          <button
            type="button"
            onClick={() =>
              setPage((current) =>
                current + 1 < totalPages ? current + 1 : current
              )
            }
            disabled={page + 1 >= totalPages}
            className="rounded-md border px-3 py-1.5 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
