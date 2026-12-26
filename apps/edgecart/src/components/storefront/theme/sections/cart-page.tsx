import { PluginSlot } from "@/components/storefront/plugin-slot";
import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useStorefrontCart } from "@/hooks/use-storefront-cart";
import {
  giftCardAmountDue,
  giftCardErrorMessage,
  giftCardLast4Label,
  isGiftCardRecoverableError,
} from "@/lib/storefront/gift-card";
import { formatMoney } from "@/lib/storefront/money";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";
import { Link } from "@tanstack/react-router";
import { Gift, ImageOff, ShoppingBag, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

type GiftAction =
  | { type: "apply"; code: string }
  | { type: "remove"; giftCardId: string };

export function CartPage(_props: ThemeSectionProps) {
  const {
    cart,
    cartId,
    isLoading,
    updateItem,
    removeItem,
    applyPromotion,
    removePromotion,
    applyGiftCard,
    removeGiftCard,
  } = useStorefrontCart();
  const { api, currencyCode, locale } = useStorefront();
  const money = (amount: number) =>
    formatMoney(amount, currencyCode, locale ?? undefined);
  const [pendingLine, setPendingLine] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [promoPending, setPromoPending] = useState(false);
  const [giftCode, setGiftCode] = useState("");
  const [giftPending, setGiftPending] = useState(false);
  const [pendingGiftAction, setPendingGiftAction] =
    useState<GiftAction | null>(null);

  async function run<T>(action: () => Promise<T>, lineId?: string) {
    setError("");
    setPendingLine(lineId ?? "cart");
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPendingLine(null);
    }
  }

  async function handlePromotion(event: FormEvent) {
    event.preventDefault();
    const code = promoCode.trim();
    if (!code || promoPending) return;
    setPromoPending(true);
    setError("");
    try {
      await applyPromotion(code);
      setPromoCode("");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPromoPending(false);
    }
  }

  async function executeGiftAction(action: GiftAction, clearSessions: boolean) {
    if (giftPending || pendingLine !== null) return;
    setGiftPending(true);
    setError("");
    try {
      if (clearSessions) {
        if (!cartId) {
          throw new Error("Cart is empty");
        }
        await api.carts.giftCards.clearPaymentSessions(cartId);
      }
      if (action.type === "apply") {
        await applyGiftCard(action.code);
        setGiftCode("");
      } else {
        await removeGiftCard(action.giftCardId);
      }
      setPendingGiftAction(null);
    } catch (err) {
      setError(giftCardErrorMessage(err) ?? errorMessage(err));
      if (!isGiftCardRecoverableError(err)) {
        setPendingGiftAction(null);
      }
    } finally {
      setGiftPending(false);
    }
  }

  async function handleGiftCard(event: FormEvent) {
    event.preventDefault();
    const code = giftCode.trim();
    if (!code || giftPending || pendingLine !== null) return;
    const action: GiftAction = { type: "apply", code };
    setPendingGiftAction(action);
    await executeGiftAction(action, false);
  }

  async function handleRemoveGiftCard(giftCardId: string) {
    if (giftPending || pendingLine !== null) return;
    const action: GiftAction = { type: "remove", giftCardId };
    setPendingGiftAction(action);
    await executeGiftAction(action, false);
  }

  if (isLoading) {
    return <Skeleton className="h-64 rounded-xl" />;
  }

  if (!cart || (cart.items.length === 0 && cart.giftCards.length === 0)) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed py-20 text-muted-foreground">
        <ShoppingBag className="h-8 w-8" />
        <p className="text-sm">Your cart is empty.</p>
        <Link
          to="/"
          className="text-sm font-medium text-foreground underline underline-offset-4"
        >
          Browse products
        </Link>
        <PluginSlot
          slot="cart.empty"
          className="w-full max-w-xl space-y-4 text-left text-foreground"
        />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="grid gap-8 lg:grid-cols-[1.6fr_1fr]">
        <div className="space-y-4">
          <h1 className="text-2xl font-semibold tracking-tight">Your cart</h1>

          {error && (
            <div className="space-y-2">
              <Alert
                variant="destructive"
                className="rounded-md border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
              >
                {error}
              </Alert>
              {pendingGiftAction && (
                <Button
                  type="button"
                  variant="link"
                  disabled={giftPending}
                  onClick={() =>
                    executeGiftAction(pendingGiftAction, true)
                  }
                  className="h-auto p-0 text-sm font-medium underline underline-offset-4"
                >
                  Cancel card payment and retry
                </Button>
              )}
            </div>
          )}

          {cart.items.length === 0 && (
            <div className="rounded-xl border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
              Your cart is empty. The gift cards below are still reserved for
              this cart and can be removed.
            </div>
          )}

          <ul
            className={
              cart.items.length === 0
                ? "hidden"
                : "divide-y rounded-xl border"
            }
          >
            {cart.items.map((item) => {
              const busy = pendingLine === item.id;
              return (
                <li key={item.id} className="flex gap-4 p-4">
                  <div className="h-20 w-20 shrink-0 overflow-hidden rounded-lg bg-muted">
                    {item.thumbnail ? (
                      <img
                        src={item.thumbnail}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center text-muted-foreground">
                        <ImageOff className="h-5 w-5" />
                      </div>
                    )}
                  </div>

                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{item.title}</p>
                        {item.variantTitle && (
                          <p className="text-sm text-muted-foreground">
                            {item.variantTitle}
                          </p>
                        )}
                      </div>
                      <p className="font-medium">
                        {money(item.total)}
                      </p>
                    </div>

                    <div className="mt-auto flex items-center justify-between gap-3">
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          aria-label="Decrease quantity"
                          disabled={busy || item.quantity <= 1}
                          onClick={() =>
                            run(
                              () => updateItem(item.id, item.quantity - 1),
                              item.id
                            )
                          }
                          className="text-sm"
                        >
                          −
                        </Button>
                        <span className="w-8 text-center text-sm">
                          {item.quantity}
                        </span>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          aria-label="Increase quantity"
                          disabled={busy}
                          onClick={() =>
                            run(
                              () => updateItem(item.id, item.quantity + 1),
                              item.id
                            )
                          }
                          className="text-sm"
                        >
                          +
                        </Button>
                      </div>

                      <Button
                        type="button"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => run(() => removeItem(item.id), item.id)}
                        className="h-auto gap-1 px-0 text-sm text-muted-foreground hover:bg-transparent hover:text-destructive"
                      >
                        <Trash2 className="h-4 w-4" />
                        Remove
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <form onSubmit={handlePromotion} className="flex gap-2">
            <Input
              value={promoCode}
              onChange={(event) => setPromoCode(event.target.value)}
              placeholder="Promo code"
              className="h-9 flex-1 px-3"
            />
            <Button
              type="submit"
              variant="outline"
              disabled={promoPending || !promoCode.trim()}
              className="h-9 px-4"
            >
              {promoPending ? "Applying..." : "Apply"}
            </Button>
          </form>

          {cart.promotions.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {cart.promotions.map((promotion) => (
                <li
                  key={promotion.id}
                  className="inline-flex items-center gap-2 rounded-full border bg-muted/50 px-3 py-1 text-xs"
                >
                  <span>{promotion.code ?? "Promotion"}</span>
                  <span className="text-muted-foreground">
                    −{money(promotion.amount)}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() =>
                      run(() => removePromotion(promotion.id), "cart")
                    }
                    className="text-muted-foreground hover:text-destructive"
                    aria-label="Remove promotion"
                  >
                    ×
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <div className="space-y-2 border-t pt-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <Gift className="h-4 w-4" />
              Gift card
            </h2>
            {cart.items.length > 0 && (
              <form onSubmit={handleGiftCard} className="flex gap-2">
                <Input
                  value={giftCode}
                  onChange={(event) => setGiftCode(event.target.value)}
                  placeholder="Gift card code"
                  autoComplete="off"
                  spellCheck={false}
                  className="h-9 flex-1 px-3 font-mono"
                />
                <Button
                  type="submit"
                  variant="outline"
                  disabled={giftPending || !giftCode.trim()}
                  className="h-9 px-4"
                >
                  {giftPending ? "Applying..." : "Apply"}
                </Button>
              </form>
            )}
            {cart.giftCards.length > 0 && (
              <ul className="space-y-1.5">
                {cart.giftCards.map((card) => (
                  <li
                    key={card.giftCardId}
                    className="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-1.5 text-xs"
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <Gift className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        {giftCardLast4Label(card.last4)}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="text-muted-foreground">
                        −{money(card.amount)}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={giftPending || pendingLine !== null}
                        onClick={() =>
                          handleRemoveGiftCard(card.giftCardId)
                        }
                        className="text-muted-foreground hover:text-destructive"
                        aria-label="Remove gift card"
                      >
                        ×
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <aside className="h-fit space-y-4 rounded-xl border p-5">
          <h2 className="font-semibold">Summary</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd>{money(cart.itemSubtotal)}</dd>
            </div>
            {cart.discountTotal > 0 && (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Discounts</dt>
                <dd>−{money(cart.discountTotal)}</dd>
              </div>
            )}
            {cart.shippingTotal > 0 && (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Shipping</dt>
                <dd>{money(cart.shippingTotal)}</dd>
              </div>
            )}
            {cart.taxTotal > 0 && (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Tax</dt>
                <dd>{money(cart.taxTotal)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t pt-2">
              <dt className="text-muted-foreground">Total</dt>
              <dd>{money(cart.total)}</dd>
            </div>
            {cart.giftCardTotal > 0 && (
              <>
                <div className="flex justify-between text-emerald-700">
                  <dt>Gift cards</dt>
                  <dd>−{money(cart.giftCardTotal)}</dd>
                </div>
                <div className="flex justify-between border-t pt-2 text-base font-semibold">
                  <dt>Amount due</dt>
                  <dd>
                    {money(
                      giftCardAmountDue(cart.total, cart.giftCardTotal)
                    )}
                  </dd>
                </div>
              </>
            )}
          </dl>

          {cart.items.length > 0 && (
            <Link
              to="/checkout"
              className={buttonVariants({ size: "lg", className: "h-10 w-full" })}
            >
              Checkout
            </Link>
          )}
          <Link
            to="/"
            className="block text-center text-sm text-muted-foreground hover:text-foreground"
          >
            Continue shopping
          </Link>
        </aside>
      </div>
    </div>
  );
}
