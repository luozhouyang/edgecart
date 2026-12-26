import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import type { GiftCardDTO, PaymentCollectionDTO } from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

export function OrderGiftCardsPanel({
  orderId,
  currencyCode,
  collection,
}: {
  orderId: string;
  currencyCode: string;
  collection: PaymentCollectionDTO | null | undefined;
}) {
  const { api, storeId } = useAdminApi();
  const usedPayments = (collection?.payments ?? []).filter(
    (payment) => payment.providerId === "gift_card"
  );
  const usedCardIds = Array.from(
    new Set(
      usedPayments
        .map((payment) => payment.metadata?.giftCardId)
        .filter((value): value is string => typeof value === "string")
    )
  ).sort();

  const purchased = useQuery<{ giftCards: GiftCardDTO[]; count: number }>({
    queryKey: ["admin-order-gift-cards", storeId ?? "none", orderId],
    queryFn: () => api!.giftCards.list({ orderId, limit: 100 }),
    enabled: Boolean(api && storeId),
  });
  const usedDetails = useQuery<GiftCardDTO[]>({
    queryKey: [
      "admin-order-used-gift-cards",
      storeId ?? "none",
      usedCardIds.join(","),
    ],
    queryFn: () => Promise.all(usedCardIds.map((id) => api!.giftCards.get(id))),
    enabled: Boolean(api && storeId && usedCardIds.length > 0),
  });

  const cards = purchased.data?.giftCards ?? [];
  const loadError = purchased.error || usedDetails.error;
  const cardLabel = (cardId: string) => {
    const card = usedDetails.data?.find((entry) => entry.id === cardId);
    return card ? `•••• ${card.codeLast4}` : cardId;
  };

  return (
    <section className="space-y-3 rounded-lg border p-4">
      <h2 className="text-sm font-semibold">Gift cards</h2>
      {loadError ? (
        <p role="alert" className="text-xs text-destructive">
          {adminErrorMessage(loadError)}
        </p>
      ) : null}
      <div>
        <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Purchased by this order
        </h3>
        {purchased.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : cards.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No gift cards purchased by this order.
          </p>
        ) : (
          <ul className="divide-y rounded-md border text-xs">
            {cards.map((card) => (
              <li
                key={card.id}
                className="flex items-center justify-between gap-2 px-2.5 py-2"
              >
                <span>
                  <span className="block font-medium">
                    •••• {card.codeLast4}
                  </span>
                  <span className="text-muted-foreground">
                    {card.status} · balance{" "}
                    {formatMoney(card.balance, card.currencyCode)}
                  </span>
                </span>
                <Link
                  to="/admin/gift-cards"
                  className="shrink-0 underline underline-offset-4"
                >
                  Manage
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Used as payment
        </h3>
        {usedPayments.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No gift cards used on this order.
          </p>
        ) : (
          <ul className="divide-y rounded-md border text-xs">
            {usedPayments.map((payment) => {
              const cardId =
                typeof payment.metadata?.giftCardId === "string"
                  ? payment.metadata.giftCardId
                  : "";
              return (
                <li
                  key={payment.id}
                  className="flex items-center justify-between gap-2 px-2.5 py-2"
                >
                  <span className="font-medium">
                    {cardId ? cardLabel(cardId) : "Gift card"}
                  </span>
                  <span className="text-muted-foreground">
                    {payment.canceledAt ? "Canceled · " : ""}
                    {formatMoney(payment.amount, currencyCode)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
