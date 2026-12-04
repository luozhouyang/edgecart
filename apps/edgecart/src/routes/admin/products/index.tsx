import { useAdminProducts } from "@/hooks/use-admin-products";
import { PRODUCT_STATUSES } from "@edgecart/contract";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { isProductStatus } from "@/lib/product-status";
import type { ProductStatus } from "@edgecart/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Package, Plus } from "lucide-react";
import { useState } from "react";

export const Route = createFileRoute("/admin/products/")({
  head: () => ({ meta: [{ title: "Products — EdgeCart" }] }),
  component: ProductsPage,
});

const PAGE_SIZE = 20;

function ProductsPage() {
  const { currentStore } = useCurrentStore();
  const { api } = useAdminRequest();
  const [q, setQ] = useState("");
  const debouncedQ = useDebouncedValue(q);
  const [status, setStatus] = useState<ProductStatus | "">("");
  const [page, setPage] = useState(0);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [handle, setHandle] = useState("");
  const [newStatus, setNewStatus] = useState<ProductStatus>("draft");
  const [error, setError] = useState<string | null>(null);

  const { data, error: loadError, isLoading, mutate } = useAdminProducts({
    q: debouncedQ.trim() || undefined,
    status: status || undefined,
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
  });

  if (!currentStore || !api) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to manage its products.
      </div>
    );
  }

  const productApi = api.products;

  const totalPages = data ? Math.ceil(data.count / PAGE_SIZE) : 0;

  async function createProduct(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const created = await productApi.create({
        title: title.trim(),
        ...(handle.trim() ? { handle: handle.trim() } : {}),
        status: newStatus,
      });
      setTitle("");
      setHandle("");
      await mutate();
      window.location.assign(`/admin/products/${created.id}`);
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-6 p-8">
      <div>
        <h1 className="text-2xl font-bold">Products</h1>
        <p className="text-sm text-muted-foreground">
          {data
            ? `${data.count} product${data.count === 1 ? "" : "s"}`
            : "Manage the catalog"}
        </p>
      </div>

      <form
        onSubmit={createProduct}
        className="flex flex-wrap items-end gap-3 rounded-lg border bg-card p-4"
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Title</span>
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="New product"
            className="h-8 w-56 rounded-md border bg-transparent px-2"
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Handle (optional)</span>
          <input
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            placeholder="auto"
            className="h-8 w-40 rounded-md border bg-transparent px-2"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Status</span>
          <select
            value={newStatus}
            onChange={(event) => {
              const value = event.target.value;
              if (isProductStatus(value)) {
                setNewStatus(value);
              }
            }}
            className="h-8 rounded-md border bg-transparent px-2"
          >
            {PRODUCT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          disabled={creating}
          className="inline-flex h-8 items-center gap-2 rounded-md bg-foreground px-3 text-sm font-medium text-background disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          {creating ? "Creating…" : "Create product"}
        </button>
      </form>

      {(error || loadError) && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {error ?? adminErrorMessage(loadError)}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <input
          value={q}
          onChange={(event) => {
            setQ(event.target.value);
            setPage(0);
          }}
          placeholder="Search title, description or handle"
          className="h-8 w-72 rounded-md border bg-transparent px-2 text-sm"
        />
        <select
          value={status}
          onChange={(event) => {
            const value = event.target.value;
            setStatus(value === "" || isProductStatus(value) ? value : "");
            setPage(0);
          }}
          className="h-8 rounded-md border bg-transparent px-2 text-sm"
        >
          <option value="">All statuses</option>
          {PRODUCT_STATUSES.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </div>

      {isLoading ? (
        <div className="h-48 animate-pulse rounded-lg bg-muted" />
      ) : !data || data.products.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-16 text-muted-foreground">
          <Package className="h-8 w-8" />
          <p className="text-sm">No products match these filters.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5">Product</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Variants</th>
                <th className="px-4 py-2.5">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.products.map((product) => (
                <tr key={product.id} className="hover:bg-muted/30">
                  <td className="px-4 py-3">
                    <Link
                      to="/admin/products/$id"
                      params={{ id: product.id }}
                      className="flex items-center gap-3"
                    >
                      {product.thumbnail ? (
                        <img
                          src={product.thumbnail}
                          alt=""
                          className="h-9 w-9 rounded-md border object-cover"
                        />
                      ) : (
                        <span className="flex h-9 w-9 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                          <Package className="h-4 w-4" />
                        </span>
                      )}
                      <span>
                        <span className="block font-medium">
                          {product.title}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          /{product.handle}
                        </span>
                      </span>
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-xs">
                      {product.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {product.variants.length}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {new Date(product.updated_at).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-3 text-sm">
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
