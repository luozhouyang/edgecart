import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import type { StorefrontOrderResponse } from "@/lib/storefront/api";
import { formatMoney } from "@/lib/storefront/money";
import {
  clearOrderTokenHash,
  getOrderToken,
  readOrderTokenFromHash,
  storeOrderToken,
} from "@/lib/storefront/session";
import type { OrderDTO } from "@edgecart/commerce";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Package, Receipt } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/store/order/$id")({
  head: () => ({ meta: [{ title: "Order confirmation" }] }),
  component: OrderPage,
});

function statusLabel(order: OrderDTO): string {
  if (order.canceled_at) return "Canceled";
  switch (order.fulfillment_status) {
    case "delivered":
      return "Delivered";
    case "shipped":
      return "Shipped";
    case "partially_shipped":
      return "Partially shipped";
    case "fulfilled":
      return "Fulfilled";
    case "partially_fulfilled":
      return "Partially fulfilled";
    default:
      return "Processing";
  }
}

function paymentLabel(order: OrderDTO): string {
  switch (order.payment_status) {
    case "captured":
      return "Paid";
    case "partially_captured":
      return "Partially paid";
    case "authorized":
      return "Authorized — charged when shipped";
    case "partially_authorized":
      return "Partially authorized";
    case "refunded":
      return "Refunded";
    case "partially_refunded":
      return "Partially refunded";
    default:
      return "Awaiting payment";
  }
}

function OrderPage() {
  const { id } = Route.useParams();
  const { request } = useStorefront();
  // A token arriving from an email link is persisted before the request so
  // the page works exactly like the tab that placed the order.
  const [linkedToken] = useState(readOrderTokenFromHash);
  const token = linkedToken ?? getOrderToken(id);

  useEffect(() => {
    if (!linkedToken) {
      return;
    }
    storeOrderToken(id, linkedToken);
    clearOrderTokenHash();
  }, [id, linkedToken]);

  const { data, error, isLoading } = useSWR<StorefrontOrderResponse>(
    ["storefront-order", id, token],
    () =>
      request<StorefrontOrderResponse>(`/store/orders/${id}`, {
        headers: token ? { "x-guest-token": token } : {},
      }),
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  if (isLoading) {
    return <div className="h-64 animate-pulse rounded-xl bg-muted" />;
  }

  if (error || !data) {
    return (
      <div className="space-y-3 py-16 text-center">
        <p className="text-muted-foreground">
          {token
            ? errorMessage(error)
            : "Guest orders can only be viewed in the browser tab that placed them. Contact the store if you need a copy of this order."}
        </p>
        <Link
          to="/store"
          className="text-sm font-medium underline underline-offset-4"
        >
          Back to the store
        </Link>
      </div>
    );
  }

  const order = data.order;
  // Amounts are formatted in the order currency, not the storefront's
  // current default, so a later region change does not relabel old orders.
  const currencyCode = order.currency_code;
  const address = order.shipping_address;

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div className="flex items-start gap-4 rounded-xl border bg-card p-6">
        <CheckCircle2 className="mt-1 h-8 w-8 shrink-0 text-emerald-600" />
        <div>
          <h1 className="text-xl font-semibold">
            Thank you — order #{order.display_id}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {paymentLabel(order)}.
            {order.email ? ` Ordered with ${order.email}.` : ""}
          </p>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            <span className="rounded-full border px-2.5 py-1">
              <Package className="mr-1 inline h-3 w-3" />
              {statusLabel(order)}
            </span>
            <span className="rounded-full border px-2.5 py-1">
              <Receipt className="mr-1 inline h-3 w-3" />
              {paymentLabel(order)}
            </span>
          </div>
        </div>
      </div>

      <section className="rounded-xl border">
        <h2 className="border-b px-5 py-3 text-sm font-semibold">Items</h2>
        <ul className="divide-y">
          {order.items.map((item) => (
            <li key={item.id} className="flex justify-between gap-3 px-5 py-3 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium">{item.title}</span>
                <span className="text-muted-foreground">
                  {item.variant_title ? `${item.variant_title} · ` : ""}×{" "}
                  {item.quantity}
                </span>
              </span>
              <span>{formatMoney(item.total, currencyCode)}</span>
            </li>
          ))}
        </ul>
        <dl className="space-y-2 border-t px-5 py-4 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd>{formatMoney(order.item_subtotal, currencyCode)}</dd>
          </div>
          {order.discount_total > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Discounts</dt>
              <dd>−{formatMoney(order.discount_total, currencyCode)}</dd>
            </div>
          )}
          {order.shipping_total > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Shipping</dt>
              <dd>{formatMoney(order.shipping_total, currencyCode)}</dd>
            </div>
          )}
          {order.tax_total > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Tax</dt>
              <dd>{formatMoney(order.tax_total, currencyCode)}</dd>
            </div>
          )}
          <div className="flex justify-between border-t pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd>{formatMoney(order.total, currencyCode)}</dd>
          </div>
        </dl>
      </section>

      {address && (
        <section className="rounded-xl border p-5 text-sm">
          <h2 className="mb-2 font-semibold">Shipping to</h2>
          <p className="text-muted-foreground">
            {[address.first_name, address.last_name]
              .filter(Boolean)
              .join(" ")}
            {address.company ? `, ${address.company}` : ""}
            <br />
            {address.address_1}
            {address.address_2 ? `, ${address.address_2}` : ""}
            <br />
            {[address.city, address.province, address.postal_code]
              .filter(Boolean)
              .join(", ")}
            <br />
            {address.country_code}
          </p>
        </section>
      )}

      <div className="text-center">
        <Link
          to="/store"
          className="text-sm font-medium underline underline-offset-4"
        >
          Continue shopping
        </Link>
      </div>
    </div>
  );
}
