import { FulfillmentPanel } from "@/components/admin/fulfillment-panel";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { OrderChangesPanel } from "@/components/admin/order-changes-panel";
import { AddressCard } from "@/components/admin/orders/order-address-card";
import { OrderEditPanel } from "@/components/admin/orders/order-edit-panel";
import { OrderGiftCardsPanel } from "@/components/admin/orders/order-gift-cards-panel";
import { OrderPluginPanels } from "@/components/admin/orders/order-plugin-panels";
import { PaymentPanel } from "@/components/admin/orders/order-payment-panel";
import { Row } from "@/components/admin/orders/order-row";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  useAdminOrder,
  useOrderPaymentCollection,
} from "@/hooks/use-admin-orders";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useState } from "react";

export const Route = createFileRoute("/admin/orders/$id")({
  head: () => ({ meta: [{ title: "Order — EdgeCart" }] }),
  component: OrderDetailPage,
});

function OrderDetailPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { order, error, isLoading, mutate: mutateOrder } = useAdminOrder(id);
  const { collection, mutate: mutateCollection } =
    useOrderPaymentCollection(order);
  const [metafieldDirty, setMetafieldDirty] = useState(false);

  useUnsavedChangesGuard({
    dirty: metafieldDirty,
    message: "Discard unsaved metafield changes and leave this order?",
  });

  async function refresh() {
    await Promise.all([mutateOrder(), mutateCollection()]);
  }

  // SWR has no data during SSR, so "not loading yet" without an order is
  // still the loading state; treating it as not-found breaks hydration.
  if (isLoading || (!order && !error)) {
    return <Skeleton className="m-8 h-64" />;
  }

  if (error || !order) {
    return (
      <div className="m-8 space-y-3">
        <p className="text-sm text-destructive">
          {error ? adminErrorMessage(error) : "Order not found."}
        </p>
        <Link
          to="/admin/orders"
          className="inline-flex items-center gap-1 text-sm underline underline-offset-4"
        >
          <ChevronLeft className="h-4 w-4" />
          Back to orders
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-8">
      <Link
        to="/admin/orders"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" />
        Orders
      </Link>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Order #{order.displayId}</h1>
          <p className="text-sm text-muted-foreground">
            {new Date(order.createdAt).toLocaleString()} ·{" "}
            {order.email ?? "Guest checkout"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <Badge variant="outline" className="px-2.5">
            {order.status.replaceAll("_", " ")}
          </Badge>
          <Badge variant="outline" className="px-2.5">
            Version {order.version}
          </Badge>
          <Badge variant="outline" className="px-2.5">
            Payment: {order.paymentStatus.replaceAll("_", " ")}
          </Badge>
          <Badge variant="outline" className="px-2.5">
            Fulfillment: {order.fulfillmentStatus.replaceAll("_", " ")}
          </Badge>
        </div>
      </div>

      <OrderEditPanel
        order={order}
        collection={collection}
        onChanged={refresh}
      />

      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <section className="space-y-4">
          <div className="overflow-hidden rounded-lg border">
            <h2 className="border-b bg-muted/40 px-4 py-2.5 text-sm font-semibold">
              Items
            </h2>
            <Table className="text-sm">
              <TableHeader className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-4 py-2 text-muted-foreground">
                    Item
                  </TableHead>
                  <TableHead className="px-4 py-2 text-right text-muted-foreground">
                    Qty
                  </TableHead>
                  <TableHead className="px-4 py-2 text-right text-muted-foreground">
                    Unit
                  </TableHead>
                  <TableHead className="px-4 py-2 text-right text-muted-foreground">
                    Total
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {order.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="px-4 py-2.5">
                      <span className="block">{item.title}</span>
                      {item.variantTitle && (
                        <span className="text-xs text-muted-foreground">
                          {item.variantTitle}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="px-4 py-2.5 text-right">
                      {item.quantity}
                    </TableCell>
                    <TableCell className="px-4 py-2.5 text-right">
                      {formatMoney(item.unitPrice, order.currencyCode)}
                    </TableCell>
                    <TableCell className="px-4 py-2.5 text-right">
                      {formatMoney(item.total, order.currencyCode)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="rounded-lg border p-4">
            <h2 className="mb-2 text-sm font-semibold">Totals</h2>
            <dl className="space-y-1.5 text-sm">
              <Row
                label="Subtotal"
                value={formatMoney(order.itemSubtotal, order.currencyCode)}
              />
              {order.discountTotal > 0 && (
                <Row
                  label="Discounts"
                  value={`−${formatMoney(order.discountTotal, order.currencyCode)}`}
                />
              )}
              {order.shippingTotal > 0 && (
                <Row
                  label="Shipping"
                  value={formatMoney(order.shippingTotal, order.currencyCode)}
                />
              )}
              {order.taxTotal > 0 && (
                <Row
                  label="Tax"
                  value={formatMoney(order.taxTotal, order.currencyCode)}
                />
              )}
              <div className="flex justify-between border-t pt-2 font-semibold">
                <dt>Total</dt>
                <dd>{formatMoney(order.total, order.currencyCode)}</dd>
              </div>
            </dl>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            {order.shippingAddress && (
              <AddressCard
                title="Shipping address"
                address={order.shippingAddress}
              />
            )}
            {order.billingAddress && (
              <AddressCard
                title="Billing address"
                address={order.billingAddress}
              />
            )}
          </div>
        </section>

        <section className="space-y-4">
          <PaymentPanel
            orderId={order.id}
            currencyCode={order.currencyCode}
            collection={collection}
            onChanged={refresh}
          />
          <OrderGiftCardsPanel
            orderId={order.id}
            currencyCode={order.currencyCode}
            collection={collection}
          />
          <FulfillmentPanel order={order} onChanged={refresh} />
          <OrderChangesPanel order={order} onChanged={refresh} />
        </section>
      </div>

      <MetafieldsEditor
        ownerType="order"
        ownerId={order.id}
        onDirtyChange={setMetafieldDirty}
      />

      <OrderPluginPanels />
    </div>
  );
}

