import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import {
  giftCardErrorMessage,
  giftCardLast4Label,
} from "@/lib/storefront/gift-card";
import { formatMoney } from "@/lib/storefront/money";
import {
  clearOrderTokenHash,
  getOrderToken,
  readOrderTokenFromHash,
  storeOrderToken,
} from "@/lib/storefront/session";
import type { GiftCardDTO, OrderDTO } from "@edgecart/contract";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Copy, Gift, Package, Receipt } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/_storefront/order/$id")({
  head: () => ({ meta: [{ title: "Order confirmation" }] }),
  component: OrderPage,
});

function statusLabel(order: OrderDTO): string {
  if (order.canceledAt) return "Canceled";
  switch (order.fulfillmentStatus) {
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
  switch (order.paymentStatus) {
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

interface PurchasedGiftCard {
  card: GiftCardDTO;
  code: string | null;
  codeError: string | null;
}

const GIFT_CARD_UNAVAILABLE =
  giftCardErrorMessage({ code: "gift_card_reveal_unavailable" }) ??
  "The full code cannot be shown for this card.";

function OrderPage() {
  const { id } = Route.useParams();
  const { api, locale } = useStorefront();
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

  const { data, error, isLoading } = useSWR<OrderDTO>(
    ["storefront-order", id, token],
    () => api.orders.get(id, { guestToken: token ?? undefined }),
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  // Gift cards bought on this order, with their codes when the server can
  // decrypt them. The list itself never carries codes; each reveal is
  // authorized by the guest token/session and audited server-side.
  const { data: purchasedGiftCards } = useSWR<PurchasedGiftCard[]>(
    data ? ["storefront-order-gift-cards", id, token] : null,
    async () => {
      const listed = await api.orders.giftCards(id, {
        guestToken: token ?? undefined,
      });
      return await Promise.all(
        listed.giftCards.map(async (card) => {
          if (!card.revealAvailable) {
            return {
              card,
              code: null,
              codeError: GIFT_CARD_UNAVAILABLE,
            };
          }
          try {
            const revealed = await api.orders.revealGiftCard(id, card.id, {
              guestToken: token ?? undefined,
            });
            return {
              card: revealed.giftCard,
              code: revealed.code,
              codeError: null,
            };
          } catch (revealError) {
            return {
              card,
              code: null,
              codeError:
                giftCardErrorMessage(revealError) ?? GIFT_CARD_UNAVAILABLE,
            };
          }
        })
      );
    },
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );
  const [copiedCardId, setCopiedCardId] = useState<string | null>(null);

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
          to="/"
          className="text-sm font-medium underline underline-offset-4"
        >
          Back to the store
        </Link>
      </div>
    );
  }

  const order = data;
  // Amounts are formatted in the order currency, not the storefront's
  // current default, so a later region change does not relabel old orders.
  const currencyCode = order.currencyCode;
  const money = (amount: number) =>
    formatMoney(amount, currencyCode, locale ?? undefined);
  const address = order.shippingAddress;

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div className="flex items-start gap-4 rounded-xl border bg-card p-6">
        <CheckCircle2 className="mt-1 h-8 w-8 shrink-0 text-emerald-600" />
        <div>
          <h1 className="text-xl font-semibold">
            Thank you — order #{order.displayId}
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
                  {item.variantTitle ? `${item.variantTitle} · ` : ""}×{" "}
                  {item.quantity}
                </span>
              </span>
              <span>{money(item.total)}</span>
            </li>
          ))}
        </ul>
        <dl className="space-y-2 border-t px-5 py-4 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd>{money(order.itemSubtotal)}</dd>
          </div>
          {order.discountTotal > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Discounts</dt>
              <dd>−{money(order.discountTotal)}</dd>
            </div>
          )}
          {order.shippingTotal > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Shipping</dt>
              <dd>{money(order.shippingTotal)}</dd>
            </div>
          )}
          {order.taxTotal > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Tax</dt>
              <dd>{money(order.taxTotal)}</dd>
            </div>
          )}
          <div className="flex justify-between border-t pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd>{money(order.total)}</dd>
          </div>
        </dl>
      </section>

      {purchasedGiftCards && purchasedGiftCards.length > 0 && (
        <section className="rounded-xl border">
          <h2 className="flex items-center gap-2 border-b px-5 py-3 text-sm font-semibold">
            <Gift className="h-4 w-4" />
            Gift cards
          </h2>
          <ul className="divide-y">
            {purchasedGiftCards.map(({ card, code, codeError }) => (
              <li key={card.id} className="space-y-1.5 px-5 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {giftCardLast4Label(card.codeLast4)}
                  </span>
                  <span className="flex items-center gap-2">
                    {card.status !== "active" && (
                      <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                        {card.status === "disabled"
                          ? "Canceled / refunded"
                          : card.status}
                      </span>
                    )}
                    <span>{money(card.initialAmount)}</span>
                  </span>
                </div>
                {code ? (
                  <div className="flex items-center gap-2">
                    <code className="rounded-md bg-muted px-2 py-1 font-mono text-xs">
                      {code}
                    </code>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(code);
                          setCopiedCardId(card.id);
                          window.setTimeout(() => {
                            setCopiedCardId((current) =>
                              current === card.id ? null : current
                            );
                          }, 2000);
                        } catch {
                          // Clipboard access can be denied; the code stays
                          // visible so the buyer can select it manually.
                        }
                      }}
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                    >
                      <Copy className="h-3 w-3" />
                      {copiedCardId === card.id ? "Copied" : "Copy code"}
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {codeError ?? GIFT_CARD_UNAVAILABLE}
                  </p>
                )}
                {card.balance !== card.initialAmount &&
                  card.status === "active" && (
                    <p className="text-xs text-muted-foreground">
                      Remaining balance: {money(card.balance)}
                    </p>
                  )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {address && (
        <section className="rounded-xl border p-5 text-sm">
          <h2 className="mb-2 font-semibold">Shipping to</h2>
          <p className="text-muted-foreground">
            {[address.firstName, address.lastName]
              .filter(Boolean)
              .join(" ")}
            {address.company ? `, ${address.company}` : ""}
            <br />
            {address.address1}
            {address.address2 ? `, ${address.address2}` : ""}
            <br />
            {[address.city, address.province, address.postalCode]
              .filter(Boolean)
              .join(", ")}
            <br />
            {address.countryCode}
          </p>
        </section>
      )}

      <div className="text-center">
        <Link
          to="/"
          className="text-sm font-medium underline underline-offset-4"
        >
          Continue shopping
        </Link>
      </div>
    </div>
  );
}
