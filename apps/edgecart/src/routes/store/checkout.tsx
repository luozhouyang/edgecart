import { StripePaymentForm } from "@/components/storefront/payment-element-form";
import { PluginSlot } from "@/components/storefront/plugin-slot";
import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import { useStorefrontCart } from "@/hooks/use-storefront-cart";
import type {
  StorefrontCollectionResponse,
  StorefrontOrderResponse,
  StorefrontProviders,
  StorefrontShippingOptionsResponse,
} from "@/lib/storefront/api";
import { findActivePaymentSession } from "@/lib/storefront/api";
import {
  clearCheckoutState,
  getCheckoutState,
  storeCheckoutState,
} from "@/lib/storefront/checkout";
import { formatMoney } from "@/lib/storefront/money";
import {
  clearCheckoutIdempotencyKey,
  clearStoredCartId,
  getCheckoutIdempotencyKey,
  getStoredCartId,
  storeOrderToken,
} from "@/lib/storefront/session";
import { getStripe, isStripeKey } from "@/lib/storefront/stripe";
import type {
  CartDTO,
  PaymentCollectionDTO,
  ShippingOptionDTO,
} from "@edgecart/commerce";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft, Loader2, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/store/checkout")({
  head: () => ({ meta: [{ title: "Checkout" }] }),
  component: CheckoutPage,
});

type Step = "details" | "shipping" | "payment";

interface AddressForm {
  email: string;
  firstName: string;
  lastName: string;
  address1: string;
  address2: string;
  city: string;
  province: string;
  postalCode: string;
  countryCode: string;
  phone: string;
}

const EMPTY_ADDRESS: AddressForm = {
  email: "",
  firstName: "",
  lastName: "",
  address1: "",
  address2: "",
  city: "",
  province: "",
  postalCode: "",
  countryCode: "",
  phone: "",
};

function shippingOptionAmount(
  option: ShippingOptionDTO,
  currencyCode: string
): number {
  return (
    option.calculated_price?.calculated_amount ??
    option.prices.find(
      (price) =>
        price.currency_code.toUpperCase() === currencyCode.toUpperCase()
    )?.amount ??
    0
  );
}

function CheckoutPage() {
  const {
    cart,
    cartId,
    isLoading,
    refresh,
    updateCart,
    selectShippingOption,
  } = useStorefrontCart();
  const { config, request, currencyCode } = useStorefront();
  const storeHandle = config.store.handle;

  const [step, setStep] = useState<Step>("details");
  const [address, setAddress] = useState<AddressForm>(EMPTY_ADDRESS);
  const [shippingOptions, setShippingOptions] = useState<ShippingOptionDTO[]>([]);
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [collection, setCollection] = useState<PaymentCollectionDTO | null>(
    null
  );
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [statusText, setStatusText] = useState("");
  const [returnUrl, setReturnUrl] = useState("");
  const resumed = useRef(false);

  useEffect(() => {
    setReturnUrl(`${window.location.origin}/store/checkout`);
  }, []);

  const { data: providers } = useSWR<StorefrontProviders>(
    "storefront-providers",
    () => request<StorefrontProviders>("/store/payment-providers"),
    { revalidateOnFocus: false }
  );
  const stripeKey =
    providers?.publishable_key && isStripeKey(providers.publishable_key)
      ? providers.publishable_key
      : null;

  // Prefill the address form from the cart once it first loads. A ref keeps
  // later cart updates from overwriting what the buyer is typing.
  const prefilled = useRef(false);
  useEffect(() => {
    if (!cart || prefilled.current) return;
    prefilled.current = true;
    setAddress({
      email: cart.email ?? "",
      firstName: cart.shipping_address?.first_name ?? "",
      lastName: cart.shipping_address?.last_name ?? "",
      address1: cart.shipping_address?.address_1 ?? "",
      address2: cart.shipping_address?.address_2 ?? "",
      city: cart.shipping_address?.city ?? "",
      province: cart.shipping_address?.province ?? "",
      postalCode: cart.shipping_address?.postal_code ?? "",
      countryCode: cart.shipping_address?.country_code ?? "",
      phone: cart.shipping_address?.phone ?? "",
    });
  }, [cart]);

  const regionCountries = config.default_region?.countries ?? [];

  const loadShippingOptions = useCallback(
    async (cartIdToUse: string) => {
      const response = await request<StorefrontShippingOptionsResponse>(
        `/store/shipping-options?cart_id=${encodeURIComponent(cartIdToUse)}`
      );
      setShippingOptions(response.shipping_options);
      setSelectedOptionId((current) => {
        if (
          current &&
          response.shipping_options.some((option) => option.id === current)
        ) {
          return current;
        }
        return response.shipping_options[0]?.id ?? null;
      });
      return response.shipping_options;
    },
    [request]
  );

  const finalizeOrder = useCallback(
    async (params: {
      cartIdToUse: string;
      sessionIdToAuthorize: string | null;
      collectionIdToUse: string;
    }) => {
      // The webhook may have authorized the payment already; the explicit
      // call is a replay-safe fallback that also reports provider state.
      let current: PaymentCollectionDTO | null = null;
      if (params.sessionIdToAuthorize) {
        try {
          const response = await request<StorefrontCollectionResponse>(
            `/store/payment-sessions/${params.sessionIdToAuthorize}/authorize`,
            { method: "POST" }
          );
          current = response.payment_collection;
        } catch (err) {
          const status = (err as { status?: number } | null)?.status;
          // 409 means the intent is not authorized yet (async method or
          // requires action); polling below gives the webhook time to land.
          if (status !== 409) {
            throw err;
          }
        }
      }

      const total = cart?.total ?? 0;
      // Zero-total carts have no collection at all; skip polling entirely so
      // the empty collection id never reaches the API.
      if (total > 0) {
        let authorized = false;
        for (let attempt = 0; attempt < 40; attempt += 1) {
          if (!current) {
            const response = await request<StorefrontCollectionResponse>(
              `/store/payment-collections/${params.collectionIdToUse}`
            );
            current = response.payment_collection;
          }
          if (
            current.authorized_amount >= total ||
            current.status === "completed"
          ) {
            authorized = true;
            break;
          }
          if (
            current.status === "canceled" ||
            current.status === "failed"
          ) {
            throw new Error("The payment was not completed. Please try again.");
          }
          setStatusText("Waiting for the payment to be confirmed...");
          await new Promise((resolve) => setTimeout(resolve, 3000));
          current = null;
        }

        if (!authorized) {
          throw new Error(
            "The payment has not been confirmed yet. If your bank is still processing it, reload this page in a moment; otherwise try again."
          );
        }
      }

      const order = await request<StorefrontOrderResponse>(
        `/store/carts/${params.cartIdToUse}/complete`,
        {
          body: {},
          idempotencyKey: getCheckoutIdempotencyKey(params.cartIdToUse),
        }
      );

      if (order.order.guest_token) {
        storeOrderToken(order.order.id, order.order.guest_token);
      }
      clearCheckoutIdempotencyKey(params.cartIdToUse);
      clearCheckoutState(params.cartIdToUse);
      clearStoredCartId(storeHandle);
      window.location.assign(`/store/order/${order.order.id}`);
    },
    [cart?.total, request, storeHandle]
  );

  // Resume after a redirect-based payment method returns to this page.
  useEffect(() => {
    if (resumed.current || !cart || !cartId) return;
    const params = new URLSearchParams(window.location.search);
    if (!params.get("payment_intent")) return;

    const state = getCheckoutState(cartId);
    const storedCartId = getStoredCartId(storeHandle);
    if (!state || storedCartId !== cartId) return;

    resumed.current = true;
    setBusy(true);
    setStatusText("Confirming your payment...");
    finalizeOrder({
      cartIdToUse: cartId,
      sessionIdToAuthorize: state.sessionId,
      collectionIdToUse: state.collectionId,
    })
      .catch((err) => {
        setError(errorMessage(err));
        setBusy(false);
      });
  }, [cart, cartId, finalizeOrder, storeHandle]);

  async function handleDetailsSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!cartId) return;
    setBusy(true);
    setError("");
    try {
      const updated = await updateCart({
        email: address.email.trim(),
        shipping_address: {
          first_name: address.firstName.trim() || null,
          last_name: address.lastName.trim() || null,
          address_1: address.address1.trim() || null,
          address_2: address.address2.trim() || null,
          city: address.city.trim() || null,
          province: address.province.trim() || null,
          postal_code: address.postalCode.trim() || null,
          country_code: address.countryCode.trim() || null,
          phone: address.phone.trim() || null,
        },
      });

      const needsShipping = updated.items.some(
        (item) => item.requires_shipping && !item.is_giftcard
      );
      if (needsShipping && updated.shipping_address) {
        const options = await loadShippingOptions(updated.id);
        if (options.length > 0) {
          setStep("shipping");
          return;
        }
        setError("No shipping methods are available for this address.");
        return;
      }
      await preparePayment(updated);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleShippingSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!cart) return;
    if (!selectedOptionId) {
      setError("Please choose a shipping method.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const updated = await selectShippingOption(
        selectedOptionId,
        cart.shipping_methods.map((method) => method.id)
      );
      await preparePayment(updated);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Creates (or refreshes) the payment collection for the current cart total
   * and reuses an active Stripe session when one exists. A total change
   * cancels the previous session server-side, so this is also the reload
   * path.
   */
  async function preparePayment(cartToPay: CartDTO) {
    if (cartToPay.total <= 0) {
      setCollection(null);
      setClientSecret(null);
      setSessionId(null);
      setStep("payment");
      return;
    }

    const collected = await request<StorefrontCollectionResponse>(
      "/store/payment-collections",
      { body: { cart_id: cartToPay.id } }
    );

    let nextCollection = collected.payment_collection;

    // Already authorized (for example the webhook landed while the page was
    // reloading, or the user pressed back after a successful confirmation):
    // skip straight to completion instead of trying to create a second
    // session, which the server would reject as "already authorized".
    if (
      nextCollection.authorized_amount >= cartToPay.total ||
      nextCollection.status === "completed"
    ) {
      setCollection(nextCollection);
      setClientSecret(null);
      setSessionId(null);
      setStep("payment");
      await handleAlreadyAuthorized(cartToPay.id, nextCollection);
      return;
    }

    let active = findActivePaymentSession(nextCollection);

    if (!active) {
      // Without a Stripe publishable key the browser cannot mount Payment
      // Element, so do not create a real PaymentIntent the buyer can never
      // confirm. The payment step renders a configuration message instead.
      if (!stripeKey) {
        setCollection(nextCollection);
        setClientSecret(null);
        setSessionId(null);
        setStep("payment");
        return;
      }

      const created = await request<StorefrontCollectionResponse>(
        `/store/payment-collections/${nextCollection.id}/sessions`,
        { body: { provider_id: "stripe" } }
      );
      nextCollection = created.payment_collection;
      active = findActivePaymentSession(nextCollection);
    }

    if (!active) {
      throw new Error(
        stripeKey
          ? "The payment session could not be created."
          : "Card payments are not configured for this deployment."
      );
    }

    const secret = active.data.client_secret;
    if (typeof secret !== "string") {
      throw new Error("The payment session is missing its client secret.");
    }

    storeCheckoutState({
      cartId: cartToPay.id,
      collectionId: nextCollection.id,
      sessionId: active.id,
      clientSecret: secret,
    });

    setCollection(nextCollection);
    setSessionId(active.id);
    setClientSecret(secret);
    setStep("payment");
  }

  /**
   * The collection is already funded: complete the order without a second
   * payment attempt. This is the reload/back-button path after a webhook or
   * a confirmation that did not finish locally.
   */
  async function handleAlreadyAuthorized(
    cartIdToUse: string,
    collectionToUse: PaymentCollectionDTO
  ) {
    setBusy(true);
    setStatusText("Finalizing your order...");
    try {
      await finalizeOrder({
        cartIdToUse,
        sessionIdToAuthorize: null,
        collectionIdToUse: collectionToUse.id,
      });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      setStatusText("");
    }
  }

  async function handlePaymentConfirmed() {
    if (!cartId || !collection || !sessionId) return;
    setBusy(true);
    setError("");
    setStatusText("Authorizing payment...");
    try {
      await finalizeOrder({
        cartIdToUse: cartId,
        sessionIdToAuthorize: sessionId,
        collectionIdToUse: collection.id,
      });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      setStatusText("");
    }
  }

  async function handleZeroTotalCheckout() {
    if (!cartId) return;
    setBusy(true);
    setError("");
    try {
      await finalizeOrder({
        cartIdToUse: cartId,
        sessionIdToAuthorize: null,
        collectionIdToUse: "",
      });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (isLoading) {
    return <div className="h-64 animate-pulse rounded-xl bg-muted" />;
  }

  if (!cart || cart.items.length === 0) {
    return (
      <div className="space-y-3 py-16 text-center">
        <p className="text-muted-foreground">Your cart is empty.</p>
        <Link
          to="/store"
          className="text-sm font-medium underline underline-offset-4"
        >
          Browse products
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto grid max-w-5xl gap-8 lg:grid-cols-[1.4fr_1fr]">
      <div className="space-y-6">
        <Link
          to="/store/cart"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft className="h-4 w-4" />
          Back to cart
        </Link>

        <h1 className="text-2xl font-semibold tracking-tight">Checkout</h1>

        {error && (
          <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        {step !== "payment" ? (
          <>
            <form
              onSubmit={
                step === "details"
                  ? handleDetailsSubmit
                  : handleShippingSubmit
              }
              className="space-y-5"
            >
            {step === "details" ? (
              <>
                <section className="space-y-3">
                  <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                    Contact
                  </h2>
                  <input
                    type="email"
                    required
                    placeholder="Email"
                    autoComplete="email"
                    value={address.email}
                    onChange={(event) =>
                      setAddress({ ...address, email: event.target.value })
                    }
                    className="h-10 w-full rounded-lg border bg-transparent px-3 text-sm"
                  />
                </section>

                <section className="space-y-3">
                  <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                    Shipping address
                  </h2>
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      placeholder="First name"
                      autoComplete="given-name"
                      value={address.firstName}
                      onChange={(event) =>
                        setAddress({
                          ...address,
                          firstName: event.target.value,
                        })
                      }
                      className="h-10 rounded-lg border bg-transparent px-3 text-sm"
                    />
                    <input
                      placeholder="Last name"
                      autoComplete="family-name"
                      value={address.lastName}
                      onChange={(event) =>
                        setAddress({
                          ...address,
                          lastName: event.target.value,
                        })
                      }
                      className="h-10 rounded-lg border bg-transparent px-3 text-sm"
                    />
                  </div>
                  <input
                    required
                    placeholder="Address"
                    autoComplete="address-line1"
                    value={address.address1}
                    onChange={(event) =>
                      setAddress({
                        ...address,
                        address1: event.target.value,
                      })
                    }
                    className="h-10 w-full rounded-lg border bg-transparent px-3 text-sm"
                  />
                  <input
                    placeholder="Apartment, suite, etc. (optional)"
                    autoComplete="address-line2"
                    value={address.address2}
                    onChange={(event) =>
                      setAddress({
                        ...address,
                        address2: event.target.value,
                      })
                    }
                    className="h-10 w-full rounded-lg border bg-transparent px-3 text-sm"
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      required
                      placeholder="City"
                      autoComplete="address-level2"
                      value={address.city}
                      onChange={(event) =>
                        setAddress({ ...address, city: event.target.value })
                      }
                      className="h-10 rounded-lg border bg-transparent px-3 text-sm"
                    />
                    <input
                      placeholder="State / Province"
                      autoComplete="address-level1"
                      value={address.province}
                      onChange={(event) =>
                        setAddress({
                          ...address,
                          province: event.target.value,
                        })
                      }
                      className="h-10 rounded-lg border bg-transparent px-3 text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <input
                      required
                      placeholder="Postal code"
                      autoComplete="postal-code"
                      value={address.postalCode}
                      onChange={(event) =>
                        setAddress({
                          ...address,
                          postalCode: event.target.value,
                        })
                      }
                      className="h-10 rounded-lg border bg-transparent px-3 text-sm"
                    />
                    {regionCountries.length > 0 ? (
                      <select
                        required
                        value={address.countryCode}
                        onChange={(event) =>
                          setAddress({
                            ...address,
                            countryCode: event.target.value,
                          })
                        }
                        className="h-10 rounded-lg border bg-transparent px-3 text-sm"
                      >
                        <option value="">Country</option>
                        {regionCountries.map((country) => (
                          <option
                            key={country.iso_2}
                            value={country.iso_2}
                          >
                            {country.display_name || country.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        required
                        placeholder="Country (ISO 2)"
                        autoComplete="country"
                        maxLength={2}
                        value={address.countryCode}
                        onChange={(event) =>
                          setAddress({
                            ...address,
                            countryCode: event.target.value.toUpperCase(),
                          })
                        }
                        className="h-10 rounded-lg border bg-transparent px-3 text-sm"
                      />
                    )}
                  </div>
                  <input
                    placeholder="Phone (optional)"
                    autoComplete="tel"
                    value={address.phone}
                    onChange={(event) =>
                      setAddress({ ...address, phone: event.target.value })
                    }
                    className="h-10 w-full rounded-lg border bg-transparent px-3 text-sm"
                  />
                </section>
              </>
            ) : (
              <section className="space-y-3">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                  Shipping method
                </h2>
                {shippingOptions.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No shipping methods are available for this address.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {shippingOptions.map((option) => {
                      const amount = shippingOptionAmount(
                        option,
                        currencyCode
                      );
                      return (
                        <li key={option.id}>
                          <label className="flex cursor-pointer items-center justify-between rounded-lg border p-3 text-sm has-[:checked]:border-foreground">
                            <span className="flex items-center gap-2">
                              <input
                                type="radio"
                                name="shipping-option"
                                checked={selectedOptionId === option.id}
                                onChange={() =>
                                  setSelectedOptionId(option.id)
                                }
                              />
                              {option.name}
                            </span>
                            <span className="font-medium">
                              {amount === 0
                                ? "Free"
                                : formatMoney(amount, currencyCode)}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}

            <button
              type="submit"
              disabled={
                busy || (step === "shipping" && !selectedOptionId)
              }
              className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Please wait...
                </>
              ) : step === "details" ? (
                "Continue"
              ) : (
                "Continue to payment"
              )}
            </button>
            </form>
            {/* Outside the checkout form: a plugin's own form must never
                submit the host form or bypass its native validation. */}
            <PluginSlot slot="checkout.beforeSubmit" />
          </>
        ) : busy && statusText ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border py-16 text-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{statusText}</p>
          </div>
        ) : cart.total <= 0 ? (
          <div className="space-y-4 rounded-xl border p-6">
            <p className="text-sm text-muted-foreground">
              This order has no amount due, so no payment is required.
            </p>
            <PluginSlot slot="checkout.beforeSubmit" />
            <button
              type="button"
              onClick={handleZeroTotalCheckout}
              disabled={busy}
              className="flex h-10 w-full items-center justify-center rounded-lg bg-primary text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              Place order
            </button>
          </div>
        ) : clientSecret && stripeKey ? (
          <div className="space-y-4 rounded-xl border p-6">
            <PluginSlot slot="checkout.beforeSubmit" />
            <StripePaymentForm
              stripePromise={getStripe(stripeKey)}
              clientSecret={clientSecret}
              amount={cart.total}
              currencyCode={currencyCode}
              returnUrl={returnUrl}
              onConfirmed={handlePaymentConfirmed}
            />
            <p className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5" />
              Secured by Stripe
            </p>
          </div>
        ) : (
          <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            Card payments are not available for this store. Contact the
            merchant to complete your order.
          </p>
        )}
      </div>

      <aside className="h-fit space-y-4 rounded-xl border p-5">
        <h2 className="font-semibold">Order summary</h2>
        <ul className="space-y-3">
          {cart.items.map((item) => (
            <li key={item.id} className="flex justify-between gap-3 text-sm">
              <span className="min-w-0">
                <span className="block truncate">{item.title}</span>
                <span className="text-muted-foreground">
                  {item.variant_title ? `${item.variant_title} · ` : ""}×{" "}
                  {item.quantity}
                </span>
              </span>
              <span>{formatMoney(item.total, currencyCode)}</span>
            </li>
          ))}
        </ul>
        <dl className="space-y-2 border-t pt-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted-foreground">Subtotal</dt>
            <dd>{formatMoney(cart.item_subtotal, currencyCode)}</dd>
          </div>
          {cart.discount_total > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Discounts</dt>
              <dd>−{formatMoney(cart.discount_total, currencyCode)}</dd>
            </div>
          )}
          {cart.shipping_total > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Shipping</dt>
              <dd>{formatMoney(cart.shipping_total, currencyCode)}</dd>
            </div>
          )}
          {cart.tax_total > 0 && (
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Tax</dt>
              <dd>{formatMoney(cart.tax_total, currencyCode)}</dd>
            </div>
          )}
          <div className="flex justify-between border-t pt-2 text-base font-semibold">
            <dt>Total</dt>
            <dd>{formatMoney(cart.total, currencyCode)}</dd>
          </div>
        </dl>
        {cart.shipping_methods.length > 0 && (
          <div className="border-t pt-3 text-sm text-muted-foreground">
            {cart.shipping_methods.map((method) => (
              <div key={method.id} className="flex justify-between">
                <span>{method.name}</span>
                <span>{formatMoney(method.total, currencyCode)}</span>
              </div>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => refresh()}
          className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          Refresh totals
        </button>
      </aside>
    </div>
  );
}
