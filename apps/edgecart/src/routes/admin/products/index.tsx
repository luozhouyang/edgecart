import { useAdminProducts } from "@/hooks/use-admin-products";
import { PRODUCT_STATUSES } from "@edgecart/contract";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { isProductStatus } from "@/lib/product-status";
import type { ProductStatus } from "@edgecart/contract";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SelectField } from "@/components/common/select-field";
import { ListPagination } from "@/components/admin/list-pagination";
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
  const { api } = useAdminApi();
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
        <Label
          htmlFor="new-product-title"
          className="flex w-56 flex-col items-start gap-1 text-sm font-normal"
        >
          <span className="text-muted-foreground">Title</span>
          <Input
            id="new-product-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="New product"
            required
          />
        </Label>
        <Label
          htmlFor="new-product-handle"
          className="flex w-40 flex-col items-start gap-1 text-sm font-normal"
        >
          <span className="text-muted-foreground">Handle (optional)</span>
          <Input
            id="new-product-handle"
            value={handle}
            onChange={(event) => setHandle(event.target.value)}
            placeholder="auto"
          />
        </Label>
        <Label
          htmlFor="new-product-status"
          className="flex w-32 flex-col items-start gap-1 text-sm font-normal"
        >
          <span className="text-muted-foreground">Status</span>
          <SelectField
            id="new-product-status"
            value={newStatus}
            onValueChange={(next) => {
              if (isProductStatus(next)) {
                setNewStatus(next);
              }
            }}
            options={PRODUCT_STATUSES.map((value) => ({
              value,
              label: value,
            }))}
          />
        </Label>
        <Button type="submit" disabled={creating}>
          <Plus className="h-4 w-4" />
          {creating ? "Creating…" : "Create product"}
        </Button>
      </form>

      {(error || loadError) && (
        <Alert variant="destructive">
          {error ?? adminErrorMessage(loadError)}
        </Alert>
      )}

      <div className="flex flex-wrap gap-3">
        <Input
          value={q}
          onChange={(event) => {
            setQ(event.target.value);
            setPage(0);
          }}
          placeholder="Search title, description or handle"
          className="w-72"
        />
        <SelectField
          value={status}
          onValueChange={(next) => {
            setStatus(next === "" || isProductStatus(next) ? next : "");
            setPage(0);
          }}
          placeholder="All statuses"
          options={[
            { value: "", label: "All statuses" },
            ...PRODUCT_STATUSES.map((value) => ({ value, label: value })),
          ]}
          className="w-40"
        />
      </div>

      {isLoading ? (
        <Skeleton className="h-48 rounded-lg" />
      ) : !data || data.products.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-16 text-muted-foreground">
          <Package className="h-8 w-8" />
          <p className="text-sm">No products match these filters.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table className="w-full text-sm">
            <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <TableRow>
                <TableHead className="px-4 py-2.5">Product</TableHead>
                <TableHead className="px-4 py-2.5">Status</TableHead>
                <TableHead className="px-4 py-2.5">Variants</TableHead>
                <TableHead className="px-4 py-2.5">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="divide-y">
              {data.products.map((product) => (
                <TableRow key={product.id} className="hover:bg-muted/30">
                  <TableCell className="px-4 py-3">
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
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <Badge variant="secondary">{product.status}</Badge>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {product.variants.length}
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {new Date(product.updatedAt).toLocaleString()}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {data ? (
        <ListPagination
          count={data.count}
          limit={PAGE_SIZE}
          offset={page * PAGE_SIZE}
          onOffsetChange={(offset) => setPage(Math.floor(offset / PAGE_SIZE))}
        />
      ) : null}
    </div>
  );
}
