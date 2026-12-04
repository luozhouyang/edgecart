import { useAdminOrders } from "@/hooks/use-admin-orders";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { isOrderStatus } from "@/lib/order-status";
import { formatMoney } from "@/lib/storefront/money";
import { ORDER_FULFILLMENT_STATUSES, ORDER_PAYMENT_STATUSES, ORDER_STATUSES } from "@edgecart/contract";
import type { OrderStatus } from "@edgecart/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PackageOpen } from "lucide-react";
import { useState } from "react";

export const Route = createFileRoute("/admin/orders/")({
  head: () => ({ meta: [{ title: "Orders — EdgeCart" }] }),
  component: OrdersPage,
});

const PAGE_SIZE = 20;

function StatusBadge({ value }: { value: string }) {
  const tone =
    value.includes("refund") || value === "canceled" || value === "not_paid"
      ? "bg-destructive/10 text-destructive"
      : value.startsWith("partially")
        ? "bg-amber-500/10 text-amber-700"
        : value === "captured" ||
            value === "authorized" ||
            value === "fulfilled" ||
            value === "delivered" ||
            value === "shipped"
          ? "bg-emerald-500/10 text-emerald-700"
          : "bg-muted text-muted-foreground";
  return (
    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs ${tone}`}>
      {value.replaceAll("_", " ")}
    </span>
  );
}

function OrdersPage() {
  const { currentStore } = useCurrentStore();
  const [status, setStatus] = useState<OrderStatus | "">("");
  const [paymentStatus, setPaymentStatus] = useState("");
  const [fulfillmentStatus, setFulfillmentStatus] = useState("");
  const [page, setPage] = useState(0);

  const { data, error, isLoading } = useAdminOrders({
    status: status || undefined,
    paymentStatus: paymentStatus || undefined,
    fulfillmentStatus: fulfillmentStatus || undefined,
    limit: PAGE_SIZE,
    offset: page * PAGE_SIZE,
  });

  if (!currentStore) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to view its orders.
      </div>
    );
  }

  const orders = data?.orders ?? [];
  const totalPages = data ? Math.ceil(data.count / PAGE_SIZE) : 0;

  return (
    <div className="space-y-6 p-8">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Orders</h1>
          <p className="text-sm text-muted-foreground">
            {data ? `${data.count} order${data.count === 1 ? "" : "s"}` : " "}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Status</span>
          <select
            value={status}
            onChange={(event) => {
              const value = event.target.value;
              setStatus(value === "" || isOrderStatus(value) ? value : "");
              setPage(0);
            }}
            className="h-8 rounded-md border bg-transparent px-2 text-sm"
          >
            <option value="">All</option>
            {ORDER_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Payment</span>
          <select
            value={paymentStatus}
            onChange={(event) => {
              setPaymentStatus(event.target.value);
              setPage(0);
            }}
            className="h-8 rounded-md border bg-transparent px-2 text-sm"
          >
            <option value="">All</option>
            {ORDER_PAYMENT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Fulfillment</span>
          <select
            value={fulfillmentStatus}
            onChange={(event) => {
              setFulfillmentStatus(event.target.value);
              setPage(0);
            }}
            className="h-8 rounded-md border bg-transparent px-2 text-sm"
          >
            <option value="">All</option>
            {ORDER_FULFILLMENT_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {adminErrorMessage(error)}
        </div>
      )}

      {isLoading ? (
        <div className="h-48 animate-pulse rounded-lg bg-muted" />
      ) : orders.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-16 text-muted-foreground">
          <PackageOpen className="h-8 w-8" />
          <p className="text-sm">No orders match these filters.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5">Order</th>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5">Customer</th>
                <th className="px-4 py-2.5">Payment</th>
                <th className="px-4 py-2.5">Fulfillment</th>
                <th className="px-4 py-2.5 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {orders.map((order) => (
                <tr key={order.id} className="hover:bg-muted/30">
                  <td className="px-4 py-3">
                    <Link
                      to="/admin/orders/$id"
                      params={{ id: order.id }}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      #{order.display_id}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-muted-foreground">
                    {new Date(order.created_at).toLocaleString()}
                  </td>
                  <td className="px-4 py-3">
                    {order.email ?? "Guest"}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge value={order.payment_status} />
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge value={order.fulfillment_status} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    {formatMoney(order.total, order.currency_code)}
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
