import { ProductCard } from "@/components/storefront/product-card";
import { useStorefront } from "@/components/storefront/storefront-provider";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, PackageSearch } from "lucide-react";
import useSWR from "swr";

export const Route = createFileRoute("/_storefront/categories/$handle")({
  head: () => ({ meta: [{ title: "Category" }] }),
  component: CategoryPage,
});

function CategoryPage() {
  const { handle } = Route.useParams();
  const { config, api, locale } = useStorefront();
  const regionId = config.default_region?.id;

  const { data: categoryData } = useSWR(
    ["storefront-categories", locale],
    () => api.categories.list({ limit: 100 }),
    { revalidateOnFocus: false }
  );
  const category =
    categoryData?.categories.find((entry) => entry.handle === handle) ?? null;

  const { data, error, isLoading } = useSWR(
    category ? ["storefront-category-products", category.id, regionId, locale] : null,
    () =>
      api.products.list({
        limit: 48,
        offset: 0,
        region_id: regionId,
        category_id: category!.id,
      }),
    { revalidateOnFocus: false }
  );

  return (
    <div className="space-y-6">
      <Link
        to="/"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> All products
      </Link>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          {category?.name ?? handle}
        </h1>
        {category?.description && (
          <p className="mt-1 max-w-2xl text-muted-foreground">
            {category.description}
          </p>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          Could not load this category.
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
          <p className="text-sm">No products in this category yet.</p>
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
