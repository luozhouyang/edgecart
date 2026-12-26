import { ListPagination } from "@/components/admin/list-pagination";
import { StatusBadge } from "@/components/admin/orders/status-badge";
import { SelectField } from "@/components/common/select-field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminOrders } from "@/hooks/use-admin-orders";
import { useAdminApi } from "@/hooks/use-admin-api";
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
import {
  createFileRoute,
  Link,
  useNavigate,
  useSearch,
} from "@tanstack/react-router";
import { FileText, PackageOpen, Plus, ReceiptText } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { DraftCreateDialog } from "@/components/admin/orders/draft-create-dialog";

interface OrdersSearch {
  view?: "drafts";
}

const PAGE_SIZE = 20;

export const Route = createFileRoute("/admin/orders/")({
  head: () => ({ meta: [{ title: "Orders — EdgeCart" }] }),
  validateSearch: (search: Record<string, unknown>): OrdersSearch =>
    search.view === "drafts" ? { view: "drafts" } : {},
  component: OrdersPage,
});

function OrdersPage() {
  const { currentStore } = useCurrentStore();
  const { api } = useAdminApi();
  const navigate = useNavigate();
  const { view } = useSearch({ strict: false }) as OrdersSearch;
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
    refetch: mutateDrafts,
  } = useQuery({
    queryKey: [
      "admin-draft-orders",
      currentStore?.id ?? "none",
      draftPage,
    ],
    queryFn: () =>
      api!.orders.drafts.list({
        limit: PAGE_SIZE,
        offset: draftPage * PAGE_SIZE,
      }),
    enabled: Boolean(activeView === "drafts" && currentStore && api),
  });

  if (!currentStore) {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Select a store to view its orders.
      </div>
    );
  }

  const orders = data?.orders ?? [];
  const drafts = draftData?.orders ?? [];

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
          <Button type="button" size="lg" onClick={() => setCreatingDraft(true)}>
            <Plus className="h-4 w-4" />
            New draft
          </Button>
        )}
      </div>

      <Tabs
        value={activeView}
        onValueChange={(next) => {
          if (next === "orders" || next === "drafts") {
            switchView(next);
          }
        }}
      >
        <TabsList
          variant="line"
          className="h-auto w-full flex-wrap justify-start gap-1 border-b"
        >
          <TabsTrigger value="orders" className="h-auto gap-1.5 px-3 py-2">
            <ReceiptText className="h-4 w-4" />
            Orders
          </TabsTrigger>
          <TabsTrigger value="drafts" className="h-auto gap-1.5 px-3 py-2">
            <FileText className="h-4 w-4" />
            Drafts
          </TabsTrigger>
        </TabsList>
      </Tabs>

      {activeView === "orders" && (
        <div className="flex flex-wrap gap-3">
          <div className="flex items-center gap-2 text-sm">
            <Label
              htmlFor="orders-status-filter"
              className="font-normal text-muted-foreground"
            >
              Status
            </Label>
            <SelectField
              id="orders-status-filter"
              value={status}
              onValueChange={(next) => {
                setStatus(next === "" || isOrderStatus(next) ? next : "");
                setPage(0);
              }}
              options={[
                { value: "", label: "All" },
                ...ORDER_STATUSES.map((value) => ({
                  value,
                  label: value.replaceAll("_", " "),
                })),
              ]}
              className="w-auto min-w-28"
            />
          </div>
          <div className="flex items-center gap-2 text-sm">
            <Label
              htmlFor="orders-payment-filter"
              className="font-normal text-muted-foreground"
            >
              Payment
            </Label>
            <SelectField
              id="orders-payment-filter"
              value={paymentStatus}
              onValueChange={(next) => {
                setPaymentStatus(next);
                setPage(0);
              }}
              options={[
                { value: "", label: "All" },
                ...ORDER_PAYMENT_STATUSES.map((value) => ({
                  value,
                  label: value.replaceAll("_", " "),
                })),
              ]}
              className="w-auto min-w-28"
            />
          </div>
          <div className="flex items-center gap-2 text-sm">
            <Label
              htmlFor="orders-fulfillment-filter"
              className="font-normal text-muted-foreground"
            >
              Fulfillment
            </Label>
            <SelectField
              id="orders-fulfillment-filter"
              value={fulfillmentStatus}
              onValueChange={(next) => {
                setFulfillmentStatus(next);
                setPage(0);
              }}
              options={[
                { value: "", label: "All" },
                ...ORDER_FULFILLMENT_STATUSES.map((value) => ({
                  value,
                  label: value.replaceAll("_", " "),
                })),
              ]}
              className="w-auto min-w-28"
            />
          </div>
        </div>
      )}

      {activeView === "orders" && error && (
        <Alert variant="destructive">
          <AlertDescription>{adminErrorMessage(error)}</AlertDescription>
        </Alert>
      )}
      {activeView === "drafts" && draftError && (
        <Alert variant="destructive">
          <AlertDescription>{adminErrorMessage(draftError)}</AlertDescription>
        </Alert>
      )}

      {activeView === "orders" ? (
        <>
          {isLoading ? (
            <Skeleton className="h-48 w-full rounded-lg" />
          ) : orders.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-16 text-muted-foreground">
              <PackageOpen className="h-8 w-8" />
              <p className="text-sm">No orders match these filters.</p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border">
              <Table className="text-sm">
                <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <TableRow>
                    <TableHead className="px-4 py-2.5 text-muted-foreground">
                      Order
                    </TableHead>
                    <TableHead className="px-4 py-2.5 text-muted-foreground">
                      Date
                    </TableHead>
                    <TableHead className="px-4 py-2.5 text-muted-foreground">
                      Customer
                    </TableHead>
                    <TableHead className="px-4 py-2.5 text-muted-foreground">
                      Payment
                    </TableHead>
                    <TableHead className="px-4 py-2.5 text-muted-foreground">
                      Fulfillment
                    </TableHead>
                    <TableHead className="px-4 py-2.5 text-right text-muted-foreground">
                      Total
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orders.map((order) => (
                    <TableRow key={order.id} className="hover:bg-muted/30">
                      <TableCell className="px-4 py-3">
                        <Link
                          to="/admin/orders/$id"
                          params={{ id: order.id }}
                          className="font-medium underline-offset-4 hover:underline"
                        >
                          #{order.displayId}
                        </Link>
                      </TableCell>
                      <TableCell className="px-4 py-3 text-muted-foreground">
                        {new Date(order.createdAt).toLocaleString()}
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        {order.email ?? "Guest"}
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        <StatusBadge value={order.paymentStatus} />
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        <StatusBadge value={order.fulfillmentStatus} />
                      </TableCell>
                      <TableCell className="px-4 py-3 text-right">
                        {formatMoney(order.total, order.currencyCode)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <ListPagination
            count={data?.count ?? 0}
            limit={PAGE_SIZE}
            offset={page * PAGE_SIZE}
            onOffsetChange={(offset) =>
              setPage(Math.floor(offset / PAGE_SIZE))
            }
          />
        </>
      ) : (
        <>
          {draftsLoading ? (
            <Skeleton className="h-48 w-full rounded-lg" />
          ) : drafts.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-16 text-muted-foreground">
              <FileText className="h-8 w-8" />
              <p className="text-sm">No draft orders yet.</p>
              <Button
                type="button"
                variant="link"
                onClick={() => setCreatingDraft(true)}
                className="text-foreground"
              >
                Create the first draft
              </Button>
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border">
              <Table className="text-sm">
                <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <TableRow>
                    <TableHead className="px-4 py-2.5 text-muted-foreground">
                      Draft
                    </TableHead>
                    <TableHead className="px-4 py-2.5 text-muted-foreground">
                      Created
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {drafts.map((draft) => (
                    <TableRow key={draft.id} className="hover:bg-muted/30">
                      <TableCell className="px-4 py-3">
                        <Link
                          to="/admin/orders/drafts/$id"
                          params={{ id: draft.id }}
                          className="font-medium underline-offset-4 hover:underline"
                        >
                          #{draft.displayId}
                        </Link>
                      </TableCell>
                      <TableCell className="px-4 py-3 text-muted-foreground">
                        {new Date(draft.createdAt).toLocaleString()}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            Draft carts own their customer, currency and totals; open a draft
            to see them.
          </p>

          <ListPagination
            count={draftData?.count ?? 0}
            limit={PAGE_SIZE}
            offset={draftPage * PAGE_SIZE}
            onOffsetChange={(offset) =>
              setDraftPage(Math.floor(offset / PAGE_SIZE))
            }
          />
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
