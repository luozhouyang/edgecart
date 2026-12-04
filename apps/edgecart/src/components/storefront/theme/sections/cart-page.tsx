import { PluginSlot } from "@/components/storefront/plugin-slot";
import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import { useStorefrontCart } from "@/hooks/use-storefront-cart";
import { formatMoney } from "@/lib/storefront/money";
import type { ThemeSectionProps } from "@edgecart/theme-renderer";
import { Link } from "@tanstack/react-router";
import { ImageOff, ShoppingBag, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

export function CartPage(_props: ThemeSectionProps) {
  const {
    cart,
    isLoading,
    updateItem,
    removeItem,
    applyPromotion,
    removePromotion,
  } = useStorefrontCart();
  const { currencyCode } = useStorefront();
  const [pendingLine, setPendingLine] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [promoCode, setPromoCode] = useState("");
  const [promoPending, setPromoPending] = useState(false);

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

  if (isLoading) {
    return <div className="h-64 animate-pulse rounded-xl bg-muted" />;
  }

  if (!cart || cart.items.length === 0) {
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
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}

          <ul className="divide-y rounded-xl border">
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
                        {formatMoney(item.total, currencyCode)}
                      </p>
                    </div>

                    <div className="mt-auto flex items-center justify-between gap-3">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          aria-label="Decrease quantity"
                          disabled={busy || item.quantity <= 1}
                          onClick={() =>
                            run(
                              () => updateItem(item.id, item.quantity - 1),
                              item.id
                            )
                          }
                          className="h-8 w-8 rounded-md border text-sm disabled:opacity-40"
                        >
                          −
                        </button>
                        <span className="w-8 text-center text-sm">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label="Increase quantity"
                          disabled={busy}
                          onClick={() =>
                            run(
                              () => updateItem(item.id, item.quantity + 1),
                              item.id
                            )
                          }
                          className="h-8 w-8 rounded-md border text-sm disabled:opacity-40"
                        >
                          +
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => run(() => removeItem(item.id), item.id)}
                        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-destructive disabled:opacity-40"
                      >
                        <Trash2 className="h-4 w-4" />
                        Remove
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <form onSubmit={handlePromotion} className="flex gap-2">
            <input
              value={promoCode}
              onChange={(event) => setPromoCode(event.target.value)}
              placeholder="Promo code"
              className="h-9 flex-1 rounded-lg border bg-transparent px-3 text-sm"
            />
            <button
              type="submit"
              disabled={promoPending || !promoCode.trim()}
              className="h-9 rounded-lg border px-4 text-sm font-medium disabled:opacity-50"
            >
              {promoPending ? "Applying..." : "Apply"}
            </button>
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
                    −{formatMoney(promotion.amount, currencyCode)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      run(() => removePromotion(promotion.id), "cart")
                    }
                    className="text-muted-foreground hover:text-destructive"
                    aria-label="Remove promotion"
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <aside className="h-fit space-y-4 rounded-xl border p-5">
          <h2 className="font-semibold">Summary</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd>{formatMoney(cart.itemSubtotal, currencyCode)}</dd>
            </div>
            {cart.discountTotal > 0 && (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Discounts</dt>
                <dd>−{formatMoney(cart.discountTotal, currencyCode)}</dd>
              </div>
            )}
            {cart.shippingTotal > 0 && (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Shipping</dt>
                <dd>{formatMoney(cart.shippingTotal, currencyCode)}</dd>
              </div>
            )}
            {cart.taxTotal > 0 && (
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Tax</dt>
                <dd>{formatMoney(cart.taxTotal, currencyCode)}</dd>
              </div>
            )}
            <div className="flex justify-between border-t pt-2 text-base font-semibold">
              <dt>Total</dt>
              <dd>{formatMoney(cart.total, currencyCode)}</dd>
            </div>
          </dl>

          <Link
            to="/checkout"
            className="flex h-10 w-full items-center justify-center rounded-lg bg-primary text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
          >
            Checkout
          </Link>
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
