import { useAdminOrders } from "@/hooks/use-admin-orders";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { isOrderStatus } from "@/lib/order-status";
import { formatMoney } from "@/lib/storefront/money";
import {
  ORDER_FULFILLMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  ORDER_STATUSES,
} from "@edgecart/contract";
import type { OrderStatus } from "@edgecart/contract";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { FileText, PackageOpen, Plus, ReceiptText } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { DraftCreateDialog } from "./-draft-create-dialog";

interface OrdersSearch {
  view?: "drafts";
}

export const Route = createFileRoute("/admin/orders/")({
  head: () => ({ meta: [{ title: "Orders — EdgeCart" }] }),
  validateSearch: (search: Record<string, unknown>): OrdersSearch =>
    search.view === "drafts" ? { view: "drafts" } : {},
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
  const { api } = useAdminRequest();
  const navigate = useNavigate();
  const { view } = Route.useSearch();
  const activeView = view === "drafts" ? "drafts" : "orders";
  const [status, setStatus] = useState<OrderStatus | "">("");
  const [paymentStatus, setPaymentStatus] = useState("");
  const [fulfillmentStatus, setFulfillmentStatus] = useState("");
  const [page, setPage] = useState(0);
  const [draftPage, setDraftPage] = useState(0);
  const [creatingDraft, setCreatingDraft] = useState(false);

  const { data, error, isLoading } = useAdminOrders(
    {
      status: status || undefined,
      paymentStatus: paymentStatus || undefined,
      fulfillmentStatus: fulfillmentStatus || undefined,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    },
    activeView === "orders"
  );

  const {
    data: draftData,
    error: draftError,
    isLoading: draftsLoading,
    mutate: mutateDrafts,
  } = useSWR(
    activeView === "drafts" && currentStore && api
      ? ["admin-draft-orders", currentStore.id, draftPage]
      : null,
    () =>
      api!.orders.drafts.list({
        limit: PAGE_SIZE,
        offset: draftPage * PAGE_SIZE,
      }),
    { revalidateOnFocus: false }
  );

  if (!currentStore) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to view its orders.
      </div>
    );
  }

  const orders = data?.orders ?? [];
  const totalPages = data ? Math.ceil(data.count / PAGE_SIZE) : 0;
  const drafts = draftData?.orders ?? [];
  const draftTotalPages = draftData
    ? Math.ceil(draftData.count / PAGE_SIZE)
    : 0;

  function switchView(next: "orders" | "drafts") {
    setPage(0);
    setDraftPage(0);
    void navigate({
      to: "/admin/orders",
      search: next === "drafts" ? { view: "drafts" } : {},
      replace: true,
    });
  }

  return (
    <div className="space-y-6 p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Orders</h1>
          <p className="text-sm text-muted-foreground">
            {activeView === "orders"
              ? data
                ? `${data.count} order${data.count === 1 ? "" : "s"}`
                : " "
              : draftData
                ? `${draftData.count} draft${
                    draftData.count === 1 ? "" : "s"
                  }`
                : " "}
          </p>
        </div>
        {activeView === "drafts" && (
          <button
            type="button"
            onClick={() => setCreatingDraft(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
          >
            <Plus className="h-4 w-4" />
            New draft
          </button>
        )}
      </div>

      <div role="tablist" className="flex flex-wrap gap-1 border-b">
        <button
          type="button"
          role="tab"
          aria-selected={activeView === "orders"}
          onClick={() => switchView("orders")}
          className={
            activeView === "orders"
              ? "-mb-px inline-flex items-center gap-1.5 border-b-2 border-foreground px-3 py-2 text-sm font-medium"
              : "-mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
          }
        >
          <ReceiptText className="h-4 w-4" />
          Orders
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeView === "drafts"}
          onClick={() => switchView("drafts")}
          className={
            activeView === "drafts"
              ? "-mb-px inline-flex items-center gap-1.5 border-b-2 border-foreground px-3 py-2 text-sm font-medium"
              : "-mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
          }
        >
          <FileText className="h-4 w-4" />
          Drafts
        </button>
      </div>

      {activeView === "orders" && (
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
      )}

      {activeView === "orders" && error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {adminErrorMessage(error)}
        </div>
      )}
      {activeView === "drafts" && draftError && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {adminErrorMessage(draftError)}
        </div>
      )}

      {activeView === "orders" ? (
        <>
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
                          #{order.displayId}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {new Date(order.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3">{order.email ?? "Guest"}</td>
                      <td className="px-4 py-3">
                        <StatusBadge value={order.paymentStatus} />
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge value={order.fulfillmentStatus} />
                      </td>
                      <td className="px-4 py-3 text-right">
                        {formatMoney(order.total, order.currencyCode)}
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
        </>
      ) : (
        <>
          {draftsLoading ? (
            <div className="h-48 animate-pulse rounded-lg bg-muted" />
          ) : drafts.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-16 text-muted-foreground">
              <FileText className="h-8 w-8" />
              <p className="text-sm">No draft orders yet.</p>
              <button
                type="button"
                onClick={() => setCreatingDraft(true)}
                className="text-sm text-foreground underline underline-offset-4"
              >
                Create the first draft
              </button>
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="px-4 py-2.5">Draft</th>
                    <th className="px-4 py-2.5">Created</th>
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {drafts.map((draft) => (
                    <tr key={draft.id} className="hover:bg-muted/30">
                      <td className="px-4 py-3">
                        <Link
                          to="/admin/orders/drafts/$id"
                          params={{ id: draft.id }}
                          className="font-medium underline-offset-4 hover:underline"
                        >
                          #{draft.displayId}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {new Date(draft.createdAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge value={draft.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            Draft carts own their customer, currency and totals; open a draft
            to see them.
          </p>

          {draftTotalPages > 1 && (
            <div className="flex items-center justify-end gap-3 text-sm">
              <button
                type="button"
                onClick={() =>
                  setDraftPage((current) => Math.max(0, current - 1))
                }
                disabled={draftPage === 0}
                className="rounded-md border px-3 py-1.5 disabled:opacity-40"
              >
                Previous
              </button>
              <span className="text-muted-foreground">
                Page {draftPage + 1} of {draftTotalPages}
              </span>
              <button
                type="button"
                onClick={() =>
                  setDraftPage((current) =>
                    current + 1 < draftTotalPages ? current + 1 : current
                  )
                }
                disabled={draftPage + 1 >= draftTotalPages}
                className="rounded-md border px-3 py-1.5 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          )}
        </>
      )}

      {creatingDraft && (
        <DraftCreateDialog
          onClose={() => setCreatingDraft(false)}
          onCreated={async (draft) => {
            await mutateDrafts();
            setCreatingDraft(false);
            await navigate({
              to: "/admin/orders/drafts/$id",
              params: { id: draft.order.id },
            });
          }}
        />
      )}
    </div>
  );
}