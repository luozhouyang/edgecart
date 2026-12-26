import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { giftCardLast4Label } from "@/lib/storefront/gift-card";
import { formatMoney } from "@/lib/storefront/money";
import {
  beginGiftCardReveal,
  giftCardRevealFor,
  hideGiftCardReveal,
  listOrderGiftCards,
  revealOrderGiftCardCode,
  storeGiftCardReveal,
  type OrderGiftCardRevealState,
} from "@/lib/storefront/order-gift-cards";
import {
  clearOrderTokenHash,
  getOrderToken,
  readOrderTokenFromHash,
  storeOrderToken,
} from "@/lib/storefront/session";
import type { GiftCardDTO, OrderDTO } from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useParams } from "@tanstack/react-router";
import {
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Gift,
  Loader2,
  Package,
  Receipt,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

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

function OrderPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const { api, config, locale } = useStorefront();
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

  const { data, error, isLoading } = useQuery<OrderDTO>({
    queryKey: ["storefront-order", config.store.id, id, token],
    queryFn: () => api.orders.get(id, { guestToken: token ?? undefined }),
  });

  // Gift cards bought on this order. The list only carries card metadata;
  // codes are revealed one card at a time from an explicit button so loading
  // or hydrating the order page never requests a reveal or writes an audit row.
  const { data: purchasedGiftCards } = useQuery<GiftCardDTO[]>({
    queryKey: ["storefront-order-gift-cards", config.store.id, id, token],
    queryFn: () =>
      listOrderGiftCards(api, id, { guestToken: token ?? undefined }),
    enabled: Boolean(data),
  });
  const [giftCardReveals, setGiftCardReveals] =
    useState<OrderGiftCardRevealState>({});
  const inFlightReveals = useRef(new Set<string>());
  const [copiedCardId, setCopiedCardId] = useState<string | null>(null);

  async function revealCard(card: GiftCardDTO) {
    if (inFlightReveals.current.has(card.id)) {
      return;
    }
    inFlightReveals.current.add(card.id);
    setGiftCardReveals((current) => beginGiftCardReveal(current, card.id));
    try {
      const reveal = await revealOrderGiftCardCode(api, id, card.id, {
        guestToken: token ?? undefined,
      });
      setGiftCardReveals((current) =>
        storeGiftCardReveal(current, card.id, reveal),
      );
    } finally {
      inFlightReveals.current.delete(card.id);
    }
  }

  function hideCard(cardId: string) {
    setGiftCardReveals((current) => hideGiftCardReveal(current, cardId));
    setCopiedCardId((current) => (current === cardId ? null : current));
  }

  if (isLoading) {
    return <Skeleton className="h-64 rounded-xl" />;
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
      <Card className="py-0">
        <CardContent className="flex items-start gap-4 p-6">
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
              <Badge variant="outline" className="h-auto px-2.5 py-1 text-xs">
                <Package className="mr-1 inline h-3 w-3" />
                {statusLabel(order)}
              </Badge>
              <Badge variant="outline" className="h-auto px-2.5 py-1 text-xs">
                <Receipt className="mr-1 inline h-3 w-3" />
                {paymentLabel(order)}
              </Badge>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card className="gap-0 py-0">
        <CardHeader className="border-b px-5 py-3">
          <CardTitle>
            <h2 className="text-sm font-semibold">Items</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <ul className="divide-y">
            {order.items.map((item) => (
              <li
                key={item.id}
                className="flex justify-between gap-3 px-5 py-3 text-sm"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {item.title}
                  </span>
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
        </CardContent>
      </Card>
      {purchasedGiftCards && purchasedGiftCards.length > 0 && (
        <Card className="gap-0 py-0">
          <CardHeader className="border-b px-5 py-3">
            <CardTitle>
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Gift className="h-4 w-4" />
                Gift cards
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <ul className="divide-y">
              {purchasedGiftCards.map((card) => {
                const reveal = giftCardRevealFor(giftCardReveals, card.id);
                const cardLabel = giftCardLast4Label(card.codeLast4);
                return (
                  <li key={card.id} className="space-y-1.5 px-5 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{cardLabel}</span>
                      <span className="flex items-center gap-2">
                        {card.status !== "active" && (
                          <Badge
                            variant="outline"
                            className="h-auto px-2 py-0.5 text-xs text-muted-foreground"
                          >
                            {card.status === "disabled"
                              ? "Canceled / refunded"
                              : card.status}
                          </Badge>
                        )}
                        <span>{money(card.initialAmount)}</span>
                      </span>
                    </div>
                    {reveal.status === "revealed" ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded-md bg-muted px-2 py-1 font-mono text-xs">
                          {reveal.code}
                        </code>
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(reveal.code);
                              setCopiedCardId(card.id);
                              window.setTimeout(() => {
                                setCopiedCardId((current) =>
                                  current === card.id ? null : current,
                                );
                              }, 2000);
                            } catch {
                              // Clipboard access can be denied; the code stays
                              // visible so the buyer can select it manually.
                            }
                          }}
                          aria-label={
                            copiedCardId === card.id
                              ? `Copied code for ${cardLabel}`
                              : `Copy code for ${cardLabel}`
                          }
                          className="h-auto gap-1 p-0 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                        >
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          {copiedCardId === card.id ? "Copied" : "Copy code"}
                        </Button>
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          onClick={() => hideCard(card.id)}
                          aria-label={`Hide code for ${cardLabel}`}
                          className="h-auto gap-1 p-0 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                        >
                          <EyeOff className="h-3 w-3" aria-hidden="true" />
                          Hide code
                        </Button>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => void revealCard(card)}
                          disabled={reveal.status === "loading"}
                          aria-busy={reveal.status === "loading"}
                          aria-label={
                            reveal.status === "loading"
                              ? `Revealing code for ${cardLabel}`
                              : `Reveal code for ${cardLabel}`
                          }
                          className="h-auto gap-1 px-2 py-1 text-xs font-medium"
                        >
                          {reveal.status === "loading" ? (
                            <>
                              <Loader2
                                className="h-3 w-3 animate-spin"
                                aria-hidden="true"
                              />
                              Revealing…
                            </>
                          ) : (
                            <>
                              <Eye className="h-3 w-3" aria-hidden="true" />
                              Reveal code
                            </>
                          )}
                        </Button>
                        {reveal.status === "error" && (
                          <p
                            role="alert"
                            className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                          >
                            {reveal.error}
                          </p>
                        )}
                      </div>
                    )}
                    {card.balance !== card.initialAmount &&
                      card.status === "active" && (
                        <p className="text-xs text-muted-foreground">
                          Remaining balance: {money(card.balance)}
                        </p>
                      )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      {address && (
        <Card className="py-0">
          <CardContent className="p-5 text-sm">
            <h2 className="mb-2 font-semibold">Shipping to</h2>
            <p className="text-muted-foreground">
              {[address.firstName, address.lastName].filter(Boolean).join(" ")}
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
          </CardContent>
        </Card>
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

export const Route = createFileRoute("/_storefront/order/$id")({
  head: () => ({ meta: [{ title: "Order confirmation" }] }),
  component: OrderPage,
});
