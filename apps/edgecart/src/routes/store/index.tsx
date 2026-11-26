import { ProductCard } from "@/components/storefront/product-card";
import { useStorefront } from "@/components/storefront/storefront-provider";
import type { StorefrontProductList } from "@/lib/storefront/api";
import { createFileRoute } from "@tanstack/react-router";
import { PackageSearch } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/store/")({
  head: () => ({ meta: [{ title: "Products" }] }),
  component: ProductListPage,
});

const PAGE_SIZE = 24;

function ProductListPage() {
  const { config, request } = useStorefront();
  const [page, setPage] = useState(0);
  const regionId = config.default_region?.id;

  const { data, error, isLoading } = useSWR<StorefrontProductList>(
    ["storefront-products", regionId, page],
    () => {
      const query = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(page * PAGE_SIZE),
      });
      if (regionId) {
        query.set("region_id", regionId);
      }
      return request<StorefrontProductList>(
        `/store/products?${query.toString()}`
      );
    },
    { revalidateOnFocus: false }
  );

  const products = data?.products ?? [];
  const totalPages = data ? Math.ceil(data.count / PAGE_SIZE) : 0;

  return (
    <div className="space-y-8">
      <section>
        <h1 className="text-2xl font-semibold tracking-tight">Products</h1>
        {config.store.description && (
          <p className="mt-1 max-w-2xl text-muted-foreground">
            {config.store.description}
          </p>
        )}
      </section>

      {isLoading && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <div
              key={index}
              className="h-72 animate-pulse rounded-xl bg-muted"
            />
          ))}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-sm text-destructive">
          Could not load products.
        </div>
      )}

      {!isLoading && !error && products.length === 0 && (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-16 text-muted-foreground">
          <PackageSearch className="h-8 w-8" />
          <p className="text-sm">
            No products are published yet.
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
        </>
      )}
    </div>
  );
}
