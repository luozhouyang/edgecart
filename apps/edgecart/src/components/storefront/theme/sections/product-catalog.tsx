import { ProductCard } from "@/components/storefront/product-card";
import { useStorefront } from "@/components/storefront/storefront-provider";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { useThemePageData } from "@/lib/storefront/page-data";
import {
  selectInitialIndexData,
  selectedProducts,
  selectedTaxonomyLists,
} from "@/lib/storefront/page-data-select";
import { normalizeSectionPageSize } from "@/lib/theme/page-size";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";
import { Link } from "@tanstack/react-router";
import { PackageSearch, Search } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";

export function ProductCatalog({
  settings,
}: ThemeSectionProps<{ pageSize?: number }>) {
  const pageSize = normalizeSectionPageSize(settings.pageSize);
  const { config, api, locale } = useStorefront();
  const [page, setPage] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const initialPage = useThemePageData();
  const initial = selectInitialIndexData(initialPage, page, search, pageSize);
  const regionId = config.defaultRegion?.id;

  const { data, error, isLoading } = useSWR(
    ["storefront-products", regionId, page, search, locale, pageSize],
    () =>
      api.products.list({
        limit: pageSize,
        offset: page * pageSize,
        regionId: regionId,
        q: search || undefined,
      }),
    {
      revalidateOnFocus: false,
      fallbackData: initial
        ? {
            products: initial.products,
            count: initial.productCount,
            offset: 0,
            limit: pageSize,
          }
        : undefined,
      revalidateOnMount: initial ? false : undefined,
    }
  );

  const { data: categoryData } = useSWR(
    ["storefront-categories", locale],
    () => api.categories.list({ limit: 100 }),
    {
      revalidateOnFocus: false,
      fallbackData: initial
        ? {
            categories: initial.categories,
            count: initial.categories.length,
            offset: 0,
            limit: 100,
          }
        : undefined,
      revalidateOnMount: initial ? false : undefined,
    }
  );
  const { data: collectionData } = useSWR(
    ["storefront-collections", locale],
    () => api.collections.list({ limit: 100 }),
    {
      revalidateOnFocus: false,
      fallbackData: initial
        ? {
            collections: initial.collections,
            count: initial.collections.length,
            offset: 0,
            limit: 100,
          }
        : undefined,
      revalidateOnMount: initial ? false : undefined,
    }
  );

  const taxonomyLists = selectedTaxonomyLists(
    initial,
    categoryData,
    collectionData
  );
  const products = selectedProducts(initial, data);
  const count = initial?.productCount ?? data?.count ?? 0;
  const totalPages = Math.ceil(count / pageSize);

  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Products</h1>
          {config.store.description && (
            <p className="mt-1 max-w-2xl text-muted-foreground">
              {config.store.description}
            </p>
          )}
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(searchInput.trim());
            setPage(0);
          }}
          className="flex w-full max-w-sm items-center gap-2"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search products"
              aria-label="Search products"
              className="h-9 bg-background pl-8 pr-3"
            />
          </div>
          <Button
            type="submit"
            variant="outline"
            className="h-9 px-3"
          >
            Search
          </Button>
        </form>
      </section>

      {((taxonomyLists.categories.length ?? 0) > 0 ||
        (taxonomyLists.collections.length ?? 0) > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {taxonomyLists.categories.map((category) => (
            <Link
              key={category.id}
              to="/categories/$handle"
              params={{ handle: category.handle }}
              className="rounded-full border px-3 py-1 text-muted-foreground transition-colors hover:text-foreground"
            >
              {category.name}
            </Link>
          ))}
          {taxonomyLists.collections.map((collection) => (
            <Link
              key={collection.id}
              to="/collections/$handle"
              params={{ handle: collection.handle }}
              className="rounded-full border px-3 py-1 text-muted-foreground transition-colors hover:text-foreground"
            >
              {collection.title}
            </Link>
          ))}
        </div>
      )}

      {isLoading && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="h-72 rounded-xl" />
          ))}
        </div>
      )}

      {error && (
        <Alert
          variant="destructive"
          className="rounded-xl border-destructive/30 bg-destructive/5 p-6 text-sm"
        >
          Could not load products.
        </Alert>
      )}

      {!isLoading && !error && products.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-16 text-muted-foreground">
          <PackageSearch className="h-8 w-8" />
          <p className="text-sm">
            {search
              ? `No products match "${search}".`
              : "No products are published yet."}
          </p>
        </div>
      )}

      {products.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {products.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>

          {totalPages > 1 && (
            <Pagination className="text-sm">
              <PaginationContent className="gap-3">
                <PaginationItem>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setPage((current) => Math.max(0, current - 1))
                    }
                    disabled={page === 0}
                    className="h-auto px-3 py-1.5"
                  >
                    Previous
                  </Button>
                </PaginationItem>
                <PaginationItem>
                  <span className="text-muted-foreground">
                    Page {page + 1} of {totalPages}
                  </span>
                </PaginationItem>
                <PaginationItem>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setPage((current) =>
                        current + 1 < totalPages ? current + 1 : current
                      )
                    }
                    disabled={page + 1 >= totalPages}
                    className="h-auto px-3 py-1.5"
                  >
                    Next
                  </Button>
                </PaginationItem>
              </PaginationContent>
            </Pagination>
          )}
        </>
      )}
    </div>
  );
}
