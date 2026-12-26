import { StripePaymentForm } from "@/components/storefront/payment-element-form";
import { PluginSlot } from "@/components/storefront/plugin-slot";
import {
  errorMessage,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import { SelectField } from "@/components/common/select-field";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { useStorefrontCart } from "@/hooks/use-storefront-cart";
import type { StorefrontProviders } from "@/lib/storefront/api";
import { findActivePaymentSession } from "@/lib/storefront/api";
import {
  clearCheckoutState,
  getCheckoutState,
  storeCheckoutState,
} from "@/lib/storefront/checkout";
import {
  giftCardAmountDue,
  giftCardErrorMessage,
  giftCardLast4Label,
  isGiftCardRecoverableError,
} from "@/lib/storefront/gift-card";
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
} from "@edgecart/contract";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, Gift, Loader2, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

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
  currencyCode: string,
): number {
  return (
    option.calculatedPrice?.calculatedAmount ??
    option.prices.find(
      (price) =>
        price.currencyCode.toUpperCase() === currencyCode.toUpperCase(),
    )?.amount ??
    0
  );
}

type GiftAction =
  { type: "apply"; code: string } | { type: "remove"; giftCardId: string };

function CheckoutPage() {
  const {
    cart,
    cartId,
    isLoading,
    refresh,
    updateCart,
    selectShippingOption,
    applyGiftCard,
    removeGiftCard,
  } = useStorefrontCart();
  const { config, api, currencyCode, locale } = useStorefront();
  const money = (amount: number) =>
    formatMoney(amount, currencyCode, locale ?? undefined);
  const storeHandle = config.store.handle;

  const [step, setStep] = useState<Step>("details");
  const [address, setAddress] = useState<AddressForm>(EMPTY_ADDRESS);
  const [shippingOptions, setShippingOptions] = useState<ShippingOptionDTO[]>(
    [],
  );
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [collection, setCollection] = useState<PaymentCollectionDTO | null>(
    null,
  );
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [statusText, setStatusText] = useState("");
  const [returnUrl, setReturnUrl] = useState("");
  const [giftCode, setGiftCode] = useState("");
  const [giftPending, setGiftPending] = useState(false);
  const [giftError, setGiftError] = useState("");
  const [pendingGiftAction, setPendingGiftAction] = useState<GiftAction | null>(
    null,
  );
  const [storedSession, setStoredSession] = useState(false);
  const resumed = useRef(false);

  const amountDue = cart
    ? giftCardAmountDue(cart.total, cart.giftCardTotal)
    : 0;
  // Editing tenders after a Stripe session exists would leave that intent
  // priced for the old amount. The server rejects it; keep the UI locked too.
  const giftCardsLocked = Boolean(clientSecret) || storedSession;

  useEffect(() => {
    setReturnUrl(`${window.location.origin}/checkout`);
  }, []);

  useEffect(() => {
    setStoredSession(cartId ? Boolean(getCheckoutState(cartId)) : false);
  }, [cartId]);

  const { data: providers } = useQuery<StorefrontProviders>({
    queryKey: ["storefront-providers", config.store.id],
    queryFn: () => api.paymentProviders.get(),
  });
  const stripeKey =
    providers?.publishableKey && isStripeKey(providers.publishableKey)
      ? providers.publishableKey
      : null;

  // Prefill the address form from the cart once it first loads. A ref keeps
  // later cart updates from overwriting what the buyer is typing.
  const prefilled = useRef(false);
  useEffect(() => {
    if (!cart || prefilled.current) return;
    prefilled.current = true;
    setAddress({
      email: cart.email ?? "",
      firstName: cart.shippingAddress?.firstName ?? "",
      lastName: cart.shippingAddress?.lastName ?? "",
      address1: cart.shippingAddress?.address1 ?? "",
      address2: cart.shippingAddress?.address2 ?? "",
      city: cart.shippingAddress?.city ?? "",
      province: cart.shippingAddress?.province ?? "",
      postalCode: cart.shippingAddress?.postalCode ?? "",
      countryCode: cart.shippingAddress?.countryCode ?? "",
      phone: cart.shippingAddress?.phone ?? "",
    });
  }, [cart]);

  const regionCountries = config.defaultRegion?.countries ?? [];

  const loadShippingOptions = useCallback(
    async (cartIdToUse: string) => {
      const options = await api.shippingOptions.list({
        cartId: cartIdToUse,
      });
      setShippingOptions(options);
      setSelectedOptionId((current) => {
        if (current && options.some((option) => option.id === current)) {
          return current;
        }
        return options[0]?.id ?? null;
      });
      return options;
    },
    [api],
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
          current = await api.paymentCollections.sessions.authorize(
            params.sessionIdToAuthorize,
          );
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
            current = await api.paymentCollections.get(
              params.collectionIdToUse,
            );
          }
          if (
            current.authorizedAmount >= total ||
            current.status === "completed"
          ) {
            authorized = true;
            break;
          }
          if (current.status === "canceled" || current.status === "failed") {
            throw new Error("The payment was not completed. Please try again.");
          }
          setStatusText("Waiting for the payment to be confirmed...");
          await new Promise((resolve) => setTimeout(resolve, 3000));
          current = null;
        }

        if (!authorized) {
          throw new Error(
            "The payment has not been confirmed yet. If your bank is still processing it, reload this page in a moment; otherwise try again.",
          );
        }
      }

      const order = await api.carts.complete(params.cartIdToUse, {
        idempotencyKey: getCheckoutIdempotencyKey(params.cartIdToUse),
      });

      if (order.guestToken) {
        storeOrderToken(order.id, order.guestToken);
      }
      clearCheckoutIdempotencyKey(params.cartIdToUse);
      clearCheckoutState(params.cartIdToUse);
      setStoredSession(false);
      clearStoredCartId(storeHandle);
      window.location.assign(`/order/${order.id}`);
    },
    [api, cart?.total, storeHandle],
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
    }).catch((err) => {
      setError(errorMessage(err));
      setBusy(false);
    });
  }, [cart, cartId, finalizeOrder, storeHandle]);

  function clearLocalPaymentState() {
    if (cartId) {
      clearCheckoutState(cartId);
    }
    setStoredSession(false);
    setClientSecret(null);
    setSessionId(null);
    setCollection(null);
    setStatusText("");
  }

  /**
   * Applies/removes the tender and, when the buyer is already on the payment
   * step, rebuilds the Stripe session for the new remaining amount. A
   * successful gift-card change must never leave a session at the old price.
   */
  async function performGiftAction(action: GiftAction) {
    const updated =
      action.type === "apply"
        ? await applyGiftCard(action.code)
        : await removeGiftCard(action.giftCardId);
    if (action.type === "apply") {
      setGiftCode("");
    }
    setPendingGiftAction(null);
    if (step === "payment") {
      await preparePayment(updated);
    }
  }

  async function runGiftAction(action: GiftAction) {
    setGiftPending(true);
    setGiftError("");
    try {
      await performGiftAction(action);
    } catch (err) {
      setGiftError(giftCardErrorMessage(err) ?? errorMessage(err));
      if (!isGiftCardRecoverableError(err)) {
        setPendingGiftAction(null);
      }
    } finally {
      setGiftPending(false);
    }
  }

  async function handleGiftCardApply(event: React.FormEvent) {
    event.preventDefault();
    const code = giftCode.trim();
    // Enter on the input, a stale callback, or another checkout write must not
    // create a tender the buyer cannot remove while a session is live.
    if (!code || giftPending || busy || giftCardsLocked || !cartId) return;
    const action: GiftAction = { type: "apply", code };
    setPendingGiftAction(action);
    await runGiftAction(action);
  }

  async function handleGiftCardRemove(giftCardId: string) {
    if (giftPending || busy || giftCardsLocked) return;
    const action: GiftAction = { type: "remove", giftCardId };
    setPendingGiftAction(action);
    await runGiftAction(action);
  }

  /**
   * Voids the provider session and retries the exact tender change that was
   * blocked. Checkout then rebuilds the session at the remaining amount.
   */
  async function handleGiftCardRecovery() {
    if (!cartId || !pendingGiftAction || giftPending || busy) return;
    const action = pendingGiftAction;
    setGiftPending(true);
    setGiftError("");
    try {
      await api.carts.giftCards.clearPaymentSessions(cartId);
      clearLocalPaymentState();
      await performGiftAction(action);
    } catch (err) {
      setGiftError(giftCardErrorMessage(err) ?? errorMessage(err));
      if (!isGiftCardRecoverableError(err)) {
        setPendingGiftAction(null);
      }
    } finally {
      setGiftPending(false);
    }
  }

  /** Unlocks tender editing without retrying an action (e.g. after reload). */
  async function handleResetPaymentSession() {
    if (!cartId || giftPending || busy) return;
    setGiftPending(true);
    setGiftError("");
    try {
      await api.carts.giftCards.clearPaymentSessions(cartId);
      clearLocalPaymentState();
      setPendingGiftAction(null);
      // The payment form was bound to the voided client secret. Return to the
      // details step; continuing rebuilds a session for the new amount.
      setStep("details");
    } catch (err) {
      setGiftError(giftCardErrorMessage(err) ?? errorMessage(err));
    } finally {
      setGiftPending(false);
    }
  }

  async function handleDetailsSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!cartId) return;
    setBusy(true);
    setError("");
    try {
      const updated = await updateCart({
        email: address.email.trim(),
        shippingAddress: {
          firstName: address.firstName.trim() || null,
          lastName: address.lastName.trim() || null,
          address1: address.address1.trim() || null,
          address2: address.address2.trim() || null,
          city: address.city.trim() || null,
          province: address.province.trim() || null,
          postalCode: address.postalCode.trim() || null,
          countryCode: address.countryCode.trim() || null,
          phone: address.phone.trim() || null,
        },
      });

      const needsShipping = updated.items.some(
        (item) => item.requiresShipping && !item.isGiftcard,
      );
      if (needsShipping && updated.shippingAddress) {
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
        cart.shippingMethods.map((method) => method.id),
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
      setStoredSession(false);
      setStep("payment");
      return;
    }

    const collected = await api.paymentCollections.create({
      cartId: cartToPay.id,
    });

    let nextCollection = collected;

    // Already authorized (for example the webhook landed while the page was
    // reloading, or the user pressed back after a successful confirmation):
    // skip straight to completion instead of trying to create a second
    // session, which the server would reject as "already authorized".
    if (
      nextCollection.authorizedAmount >= cartToPay.total ||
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

      const created = await api.paymentCollections.sessions.create(
        nextCollection.id,
        { providerId: "stripe" },
      );
      nextCollection = created;
      active = findActivePaymentSession(nextCollection);
    }

    if (!active) {
      throw new Error(
        stripeKey
          ? "The payment session could not be created."
          : "Card payments are not configured for this deployment.",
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
    setStoredSession(true);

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
    collectionToUse: PaymentCollectionDTO,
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
      // A cart fully covered by gift cards still has a collection (the
      // tenders are payment rows), so completion must poll that collection's
      // authorized total instead of treating the order as free.
      const collectionId =
        (cart?.total ?? 0) > 0
          ? (await api.paymentCollections.create({ cartId })).id
          : "";
      await finalizeOrder({
        cartIdToUse: cartId,
        sessionIdToAuthorize: null,
        collectionIdToUse: collectionId,
      });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (isLoading) {
    return <Skeleton className="h-64 rounded-xl" />;
  }

  if (!cart || cart.items.length === 0) {
    return (
      <div className="space-y-3 py-16 text-center">
        <p className="text-muted-foreground">Your cart is empty.</p>
        <Link
          to="/"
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
          to="/cart"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft className="h-4 w-4" />
          Back to cart
        </Link>

        <h1 className="text-2xl font-semibold tracking-tight">Checkout</h1>

        {error && (
          <Alert
            variant="destructive"
            className="rounded-md border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
          >
            {error}
          </Alert>
        )}

        {step !== "payment" ? (
          <>
            <form
              onSubmit={
                step === "details" ? handleDetailsSubmit : handleShippingSubmit
              }
              className="space-y-5"
            >
              {step === "details" ? (
                <>
                  <section className="space-y-3">
                    <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                      Contact
                    </h2>
                    <Input
                      type="email"
                      required
                      placeholder="Email"
                      autoComplete="email"
                      value={address.email}
                      onChange={(event) =>
                        setAddress({ ...address, email: event.target.value })
                      }
                      className="h-10 px-3"
                    />
                  </section>

                  <section className="space-y-3">
                    <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                      Shipping address
                    </h2>
                    <div className="grid grid-cols-2 gap-3">
                      <Input
                        placeholder="First name"
                        autoComplete="given-name"
                        value={address.firstName}
                        onChange={(event) =>
                          setAddress({
                            ...address,
                            firstName: event.target.value,
                          })
                        }
                        className="h-10 px-3"
                      />
                      <Input
                        placeholder="Last name"
                        autoComplete="family-name"
                        value={address.lastName}
                        onChange={(event) =>
                          setAddress({
                            ...address,
                            lastName: event.target.value,
                          })
                        }
                        className="h-10 px-3"
                      />
                    </div>
                    <Input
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
                      className="h-10 px-3"
                    />
                    <Input
                      placeholder="Apartment, suite, etc. (optional)"
                      autoComplete="address-line2"
                      value={address.address2}
                      onChange={(event) =>
                        setAddress({
                          ...address,
                          address2: event.target.value,
                        })
                      }
                      className="h-10 px-3"
                    />
                    <div className="grid grid-cols-2 gap-3">
                      <Input
                        required
                        placeholder="City"
                        autoComplete="address-level2"
                        value={address.city}
                        onChange={(event) =>
                          setAddress({ ...address, city: event.target.value })
                        }
                        className="h-10 px-3"
                      />
                      <Input
                        placeholder="State / Province"
                        autoComplete="address-level1"
                        value={address.province}
                        onChange={(event) =>
                          setAddress({
                            ...address,
                            province: event.target.value,
                          })
                        }
                        className="h-10 px-3"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <Input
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
                        className="h-10 px-3"
                      />
                      {regionCountries.length > 0 ? (
                        <SelectField
                          id="checkout-country"
                          value={address.countryCode}
                          onValueChange={(next) =>
                            setAddress({
                              ...address,
                              countryCode: next,
                            })
                          }
                          required
                          placeholder="Country"
                          aria-label="Country"
                          className="h-10"
                          options={[
                            { value: "", label: "Country" },
                            ...regionCountries.map((country) => ({
                              value: country.iso2,
                              label: country.displayName || country.name,
                            })),
                          ]}
                        />
                      ) : (
                        <Input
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
                          className="h-10 px-3"
                        />
                      )}
                    </div>
                    <Input
                      placeholder="Phone (optional)"
                      autoComplete="tel"
                      value={address.phone}
                      onChange={(event) =>
                        setAddress({ ...address, phone: event.target.value })
                      }
                      className="h-10 px-3"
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
                    <RadioGroup
                      name="shipping-option"
                      aria-label="Shipping method"
                      value={selectedOptionId ?? ""}
                      onValueChange={(value) => {
                        if (typeof value === "string") {
                          setSelectedOptionId(value);
                        }
                      }}
                      className="space-y-2"
                    >
                      {shippingOptions.map((option) => {
                        const amount = shippingOptionAmount(
                          option,
                          currencyCode,
                        );
                        return (
                          <Label
                            key={option.id}
                            className="flex cursor-pointer items-center justify-between gap-0 rounded-lg border p-3 text-sm font-normal has-[:checked]:border-foreground"
                          >
                            <span className="flex items-center gap-2">
                              <RadioGroupItem
                                value={option.id}
                                aria-label={option.name}
                              />
                              {option.name}
                            </span>
                            <span className="font-medium">
                              {amount === 0 ? "Free" : money(amount)}
                            </span>
                          </Label>
                        );
                      })}
                    </RadioGroup>
                  )}
                </section>
              )}

              <Button
                type="submit"
                size="lg"
                disabled={busy || (step === "shipping" && !selectedOptionId)}
                className="h-10 w-full gap-2"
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
              </Button>
            </form>
            {/* Outside the checkout form: a plugin's own form must never
                submit the host form or bypass its native validation. */}
            <PluginSlot slot="checkout.beforeSubmit" />
          </>
        ) : busy && statusText ? (
          <Card className="py-16">
            <CardContent className="flex flex-col items-center gap-3 text-center">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">{statusText}</p>
            </CardContent>
          </Card>
        ) : amountDue <= 0 ? (
          <Card className="py-0">
            <CardContent className="space-y-4 p-6">
              <p className="text-sm text-muted-foreground">
                {cart.giftCardTotal > 0 && cart.total > 0
                  ? "Your gift cards cover this order, so no payment is required."
                  : "This order has no amount due, so no payment is required."}
              </p>
              <PluginSlot slot="checkout.beforeSubmit" />
              <Button
                type="button"
                size="lg"
                onClick={handleZeroTotalCheckout}
                disabled={busy}
                className="h-10 w-full"
              >
                Place order
              </Button>
            </CardContent>
          </Card>
        ) : clientSecret && stripeKey ? (
          <Card className="py-0">
            <CardContent className="space-y-4 p-6">
              <PluginSlot slot="checkout.beforeSubmit" />
              <StripePaymentForm
                stripePromise={getStripe(stripeKey)}
                clientSecret={clientSecret}
                amount={amountDue}
                currencyCode={currencyCode}
                locale={locale ?? undefined}
                returnUrl={returnUrl}
                onConfirmed={handlePaymentConfirmed}
              />
              <p className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5" />
                Secured by Stripe
              </p>
            </CardContent>
          </Card>
        ) : (
          <Alert
            variant="destructive"
            className="rounded-md border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
          >
            Card payments are not available for this store. Contact the merchant
            to complete your order.
          </Alert>
        )}
      </div>

      <aside className="h-fit">
        <Card className="gap-0 py-0">
          <CardHeader className="px-5 pt-5 pb-0">
            <CardTitle>
              <h2 className="font-semibold">Order summary</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 px-5 pb-5">
            <ul className="space-y-3">
              {cart.items.map((item) => (
                <li
                  key={item.id}
                  className="flex justify-between gap-3 text-sm"
                >
                  <span className="min-w-0">
                    <span className="block truncate">{item.title}</span>
                    <span className="text-muted-foreground">
                      {item.variantTitle ? `${item.variantTitle} · ` : ""}×{" "}
                      {item.quantity}
                    </span>
                  </span>
                  <span>{money(item.total)}</span>
                </li>
              ))}
            </ul>
            <dl className="space-y-2 border-t pt-3 text-sm">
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
                    <dd>{money(amountDue)}</dd>
                  </div>
                </>
              )}
            </dl>
            {cart.shippingMethods.length > 0 && (
              <div className="border-t pt-3 text-sm text-muted-foreground">
                {cart.shippingMethods.map((method) => (
                  <div key={method.id} className="flex justify-between">
                    <span>{method.name}</span>
                    <span>{money(method.total)}</span>
                  </div>
                ))}
              </div>
            )}
            <div className="space-y-2 border-t pt-4">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Gift className="h-4 w-4" />
                Gift card
              </h2>

              {!giftCardsLocked && (
                <form onSubmit={handleGiftCardApply} className="flex gap-2">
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
                    disabled={giftPending || !giftCode.trim() || busy}
                    className="h-9 px-4"
                  >
                    {giftPending ? "Applying..." : "Apply"}
                  </Button>
                </form>
              )}

              {giftCardsLocked && (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Gift cards cannot be changed once card payment has started.
                  </p>
                  <Button
                    type="button"
                    variant="link"
                    disabled={giftPending || busy}
                    onClick={
                      pendingGiftAction
                        ? handleGiftCardRecovery
                        : handleResetPaymentSession
                    }
                    className="h-auto p-0 text-xs font-medium underline underline-offset-4"
                  >
                    {giftPending
                      ? "Resetting payment…"
                      : pendingGiftAction
                        ? "Cancel card payment and retry"
                        : "Reset payment session"}
                  </Button>
                </div>
              )}

              {giftError && (
                <div className="space-y-2">
                  <Alert
                    variant="destructive"
                    className="rounded-md border-destructive/30 bg-destructive/5 px-3 py-2 text-xs"
                  >
                    {giftError}
                  </Alert>
                  {pendingGiftAction && !giftCardsLocked && (
                    <Button
                      type="button"
                      variant="link"
                      disabled={giftPending || busy}
                      onClick={handleGiftCardRecovery}
                      className="h-auto p-0 text-xs font-medium underline underline-offset-4"
                    >
                      Cancel card payment and retry
                    </Button>
                  )}
                </div>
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
                        {!giftCardsLocked && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={giftPending || busy}
                            onClick={() =>
                              handleGiftCardRemove(card.giftCardId)
                            }
                            className="text-muted-foreground hover:text-destructive"
                            aria-label="Remove gift card"
                          >
                            ×
                          </Button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <Button
              type="button"
              variant="link"
              onClick={() => refresh()}
              className="h-auto p-0 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              Refresh totals
            </Button>
          </CardContent>
        </Card>
      </aside>
    </div>
  );
}

export const Route = createFileRoute("/_storefront/checkout")({
  head: () => ({ meta: [{ title: "Checkout" }] }),
  component: CheckoutPage,
});
