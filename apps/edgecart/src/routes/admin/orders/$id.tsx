import { FulfillmentPanel } from "@/components/admin/fulfillment-panel";
import { MetafieldsEditor } from "@/components/admin/metafields-editor";
import { OrderChangesPanel } from "@/components/admin/order-changes-panel";
import { OrderEditPanel } from "./-order-edit-panel";
import {
  PluginBlocks,
  readPluginAdmin,
} from "@/components/admin/plugin-blocks";
import { useAdminRequest } from "@/hooks/use-admin-request";
import {
  useAdminOrder,
  useOrderPaymentCollection,
} from "@/hooks/use-admin-orders";
import { readPluginManifest, usePluginCatalog } from "@/hooks/use-plugins";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  currencyDecimals,
  formatMoney,
  majorToMinor,
  minorToMajor,
} from "@/lib/storefront/money";
import type {
  GiftCardDTO,
  PaymentCollectionDTO,
  PaymentDTO,
} from "@edgecart/contract";
import type { Block } from "@edgecart/plugin-blocks";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";

export const Route = createFileRoute("/admin/orders/$id")({
  head: () => ({ meta: [{ title: "Order — EdgeCart" }] }),
  component: OrderDetailPage,
});

/**
 * Mutations only render on an order page, which requires a selected store;
 * throwing here is a programming error, not a user-facing state.
 */
function useRequiredAdminApi() {
  const { api } = useAdminRequest();
  if (!api) {
    throw new Error("Select a store before managing orders");
  }
  return api;
}

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function paymentCaptured(payment: PaymentDTO): number {
  return payment.captures.reduce((sum, capture) => sum + capture.amount, 0);
}

function paymentRefunded(payment: PaymentDTO): number {
  return payment.refunds
    .filter((refund) => refund.status === "succeeded")
    .reduce((sum, refund) => sum + refund.amount, 0);
}

function OrderDetailPage() {
  const { id } = Route.useParams();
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
    return <div className="m-8 h-64 animate-pulse rounded-lg bg-muted" />;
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
          <span className="rounded-full border px-2.5 py-1">
            {order.status.replaceAll("_", " ")}
          </span>
          <span className="rounded-full border px-2.5 py-1">
            Version {order.version}
          </span>
          <span className="rounded-full border px-2.5 py-1">
            Payment: {order.paymentStatus.replaceAll("_", " ")}
          </span>
          <span className="rounded-full border px-2.5 py-1">
            Fulfillment: {order.fulfillmentStatus.replaceAll("_", " ")}
          </span>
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
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-2">Item</th>
                  <th className="px-4 py-2 text-right">Qty</th>
                  <th className="px-4 py-2 text-right">Unit</th>
                  <th className="px-4 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {order.items.map((item) => (
                  <tr key={item.id}>
                    <td className="px-4 py-2.5">
                      <span className="block">{item.title}</span>
                      {item.variantTitle && (
                        <span className="text-xs text-muted-foreground">
                          {item.variantTitle}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {item.quantity}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {formatMoney(item.unitPrice, order.currencyCode)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {formatMoney(item.total, order.currencyCode)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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

function OrderGiftCardsPanel({
  orderId,
  currencyCode,
  collection,
}: {
  orderId: string;
  currencyCode: string;
  collection: PaymentCollectionDTO | null | undefined;
}) {
  const { api, storeId } = useAdminRequest();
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

  const purchased = useSWR<{ giftCards: GiftCardDTO[]; count: number }>(
    api && storeId
      ? ["admin-order-gift-cards", storeId, orderId]
      : null,
    () => api!.giftCards.list({ orderId, limit: 100 }),
    { revalidateOnFocus: false }
  );
  const usedDetails = useSWR<GiftCardDTO[]>(
    api && storeId && usedCardIds.length > 0
      ? ["admin-order-used-gift-cards", storeId, usedCardIds.join(",")]
      : null,
    () => Promise.all(usedCardIds.map((id) => api!.giftCards.get(id))),
    { revalidateOnFocus: false }
  );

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

/**
 * Declarative panels contributed by installed plugins. Each manifest is
 * parsed independently so one malformed plugin cannot take down the order
 * page or hide the panels of other plugins.
 */
function OrderPluginPanels() {
  const { releases, installations, error, isLoading } = usePluginCatalog();

  if (isLoading) {
    return null;
  }

  if (error) {
    return (
      <p
        role="alert"
        className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
      >
        Plugin panels could not be loaded: {adminErrorMessage(error)}
      </p>
    );
  }

  const releasesById = new Map(
    releases.map((release) => [release.id, release])
  );
  const panels: {
    installationId: string;
    name: string;
    version: string;
    blocks: Block[];
  }[] = [];
  const warnings: { installationId: string; name: string; message: string }[] =
    [];

  for (const installation of installations) {
    if (installation.status !== "active") {
      continue;
    }
    if (!installation.grantedCapabilities.includes("admin:ui")) {
      continue;
    }
    const release = releasesById.get(installation.releaseId);
    if (!release) {
      continue;
    }
    const name =
      readPluginManifest(release)?.name ?? installation.pluginId;
    const admin = readPluginAdmin(release.manifest);
    if (admin.error) {
      warnings.push({
        installationId: installation.id,
        name,
        message: admin.error.message,
      });
      continue;
    }
    const orderPanel = admin.config?.orderPanel ?? [];
    if (orderPanel.length > 0) {
      panels.push({
        installationId: installation.id,
        name,
        version: installation.version,
        blocks: orderPanel,
      });
    }
  }

  if (panels.length === 0 && warnings.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="plugin-panels-heading" className="space-y-4">
      <h2 id="plugin-panels-heading" className="text-lg font-semibold">
        Plugin panels
      </h2>

      {warnings.map((warning) => (
        <p
          key={warning.installationId}
          role="alert"
          className="rounded-lg border border-amber-600/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
        >
          {warning.name} could not render its order panel: {warning.message}
        </p>
      ))}

      {panels.map((panel) => (
        <div key={panel.installationId} className="rounded-lg border">
          <h3 className="border-b bg-muted/40 px-4 py-2.5 text-sm font-semibold">
            {panel.name} · v{panel.version}
          </h3>
          <div className="p-4">
            <PluginBlocks blocks={panel.blocks} />
          </div>
        </div>
      ))}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function AddressCard({
  title,
  address,
}: {
  title: string;
  address: {
    firstName: string | null;
    lastName: string | null;
    company: string | null;
    address1: string | null;
    address2: string | null;
    city: string | null;
    province: string | null;
    postalCode: string | null;
    countryCode: string | null;
  };
}) {
  return (
    <div className="rounded-lg border p-4 text-sm">
      <h2 className="mb-2 font-semibold">{title}</h2>
      <p className="text-muted-foreground">
        {[address.firstName, address.lastName]
          .filter(Boolean)
          .join(" ") || "—"}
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
    </div>
  );
}

function PaymentPanel({
  orderId,
  currencyCode,
  collection,
  onChanged,
}: {
  orderId: string;
  currencyCode: string;
  collection: PaymentCollectionDTO | null;
  onChanged: () => Promise<void>;
}) {
  const api = useRequiredAdminApi();
  const [error, setError] = useState("");
  const [cancelBusy, setCancelBusy] = useState(false);

  async function cancelOrder() {
    if (!window.confirm("Cancel this order? Reservations will be released.")) {
      return;
    }
    setCancelBusy(true);
    setError("");
    try {
      await api.orders.cancel(orderId);
      await onChanged();
    } catch (err) {
      setError(adminErrorMessage(err));
    } finally {
      setCancelBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border">
        <h2 className="border-b bg-muted/40 px-4 py-2.5 text-sm font-semibold">
          Payment
        </h2>

        {!collection ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">
            No payment collection is linked to this order.
          </p>
        ) : (
          <div className="space-y-4 p-4">
            <dl className="space-y-1.5 text-sm">
              <Row label="Status" value={collection.status.replaceAll("_", " ")} />
              <Row
                label="Amount"
                value={formatMoney(collection.amount, currencyCode)}
              />
              <Row
                label="Authorized"
                value={formatMoney(collection.authorizedAmount, currencyCode)}
              />
              <Row
                label="Captured"
                value={formatMoney(collection.capturedAmount, currencyCode)}
              />
              <Row
                label="Refunded"
                value={formatMoney(collection.refundedAmount, currencyCode)}
              />
            </dl>

            {collection.sessions.length > 0 && (
              <div>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Sessions
                </h3>
                <ul className="space-y-1 text-xs text-muted-foreground">
                  {collection.sessions.map((session) => (
                    <li
                      key={session.id}
                      className="flex justify-between gap-2"
                    >
                      <span>
                        {session.providerId} · {session.status.replaceAll("_", " ")}
                      </span>
                      <span>
                        {formatMoney(session.amount, currencyCode)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {collection.payments.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No payment has been authorized yet.
              </p>
            ) : (
              <div className="space-y-4">
                {collection.payments.map((payment) => (
                  <PaymentCard
                    key={payment.id}
                    payment={payment}
                    currencyCode={currencyCode}
                    onChanged={onChanged}
                    onError={setError}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {error && (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {collection?.capturedAmount === 0 && (
        <button
          type="button"
          onClick={cancelOrder}
          disabled={cancelBusy}
          className="w-full rounded-md border border-destructive/40 px-4 py-2 text-sm font-medium text-destructive disabled:opacity-50"
        >
          {cancelBusy ? "Canceling..." : "Cancel order"}
        </button>
      )}
    </div>
  );
}

function PaymentCard({
  payment,
  currencyCode,
  onChanged,
  onError,
}: {
  payment: PaymentDTO;
  currencyCode: string;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const api = useRequiredAdminApi();
  const decimals = currencyDecimals(currencyCode);
  const captured = paymentCaptured(payment);
  const refunded = paymentRefunded(payment);
  const capturable = payment.amount - captured;
  const refundable = captured - refunded;

  // The amount inputs follow the payment's money state whenever it changes
  // (a capture makes the refundable amount non-zero, for example). The effect
  // runs only when one of the maxima actually changes, so typing is not
  // overwritten by an unrelated re-render.
  const captureDefault = minorToMajor(capturable, currencyCode).toFixed(
    decimals
  );
  const refundDefault = minorToMajor(
    Math.max(refundable, 0),
    currencyCode
  ).toFixed(decimals);
  const [captureAmount, setCaptureAmount] = useState(captureDefault);
  const [refundAmount, setRefundAmount] = useState(refundDefault);
  useEffect(() => {
    setCaptureAmount(captureDefault);
  }, [captureDefault]);
  useEffect(() => {
    setRefundAmount(refundDefault);
  }, [refundDefault]);
  const [busy, setBusy] = useState<"capture" | "refund" | null>(null);
  const captureKey = useRef(newKey());
  const refundKey = useRef(newKey());
  const [failedAction, setFailedAction] = useState<
    "capture" | "refund" | null
  >(null);

  /**
   * A failed attempt keeps its idempotency key: if the provider actually
   * moved money but the local write failed, retrying with the same key
   * replays the provider's original result instead of moving money twice.
   * Starting a deliberately new attempt rotates the key.
   */
  function startNewAttempt(action: "capture" | "refund") {
    if (action === "capture") {
      captureKey.current = newKey();
    } else {
      refundKey.current = newKey();
    }
    setFailedAction(null);
  }

  async function submitCapture() {
    const amount = majorToMinor(captureAmount, currencyCode);
    if (!Number.isFinite(amount) || amount <= 0) {
      onError("Enter a capture amount greater than zero.");
      return;
    }
    setBusy("capture");
    setFailedAction(null);
    try {
      await api.payments.capture(
        payment.id,
        { amount },
        { idempotencyKey: captureKey.current }
      );
      captureKey.current = newKey();
      await onChanged();
    } catch (err) {
      setFailedAction("capture");
      onError(adminErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function submitRefund() {
    const amount = majorToMinor(refundAmount, currencyCode);
    if (!Number.isFinite(amount) || amount <= 0) {
      onError("Enter a refund amount greater than zero.");
      return;
    }
    if (
      !window.confirm(
        `Refund ${formatMoney(amount, currencyCode)}? This moves money at the provider.`
      )
    ) {
      return;
    }
    setBusy("refund");
    setFailedAction(null);
    try {
      await api.payments.refund(
        payment.id,
        { amount },
        { idempotencyKey: refundKey.current }
      );
      refundKey.current = newKey();
      await onChanged();
    } catch (err) {
      setFailedAction("refund");
      onError(adminErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-md border p-3">
      <div className="flex items-start justify-between gap-2 text-sm">
        <div>
          <p className="font-medium">
            {payment.providerId} ·{" "}
            {formatMoney(payment.amount, currencyCode)}
          </p>
          <p className="text-xs text-muted-foreground">
            {payment.capturedAt ? "Captured" : "Authorized"} ·{" "}
            {new Date(payment.createdAt).toLocaleString()}
          </p>
        </div>
        <div className="text-right text-xs text-muted-foreground">
          <p>Captured {formatMoney(captured, currencyCode)}</p>
          <p>Refunded {formatMoney(refunded, currencyCode)}</p>
        </div>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-muted-foreground">
            Capture amount
          </label>
          <div className="flex gap-1.5">
            <input
              value={captureAmount}
              onChange={(event) => setCaptureAmount(event.target.value)}
              inputMode="decimal"
              disabled={capturable <= 0}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm disabled:opacity-40"
            />
            <button
              type="button"
              onClick={submitCapture}
              disabled={busy !== null || capturable <= 0}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-40"
            >
              {busy === "capture" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              Capture
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-muted-foreground">
            Refund amount
          </label>
          <div className="flex gap-1.5">
            <input
              value={refundAmount}
              onChange={(event) => setRefundAmount(event.target.value)}
              inputMode="decimal"
              disabled={refundable <= 0}
              className="h-8 w-full rounded-md border bg-transparent px-2 text-sm disabled:opacity-40"
            />
            <button
              type="button"
              onClick={submitRefund}
              disabled={busy !== null || refundable <= 0}
              className="inline-flex items-center gap-1 rounded-md border border-destructive/40 px-3 text-xs font-medium text-destructive disabled:opacity-40"
            >
              {busy === "refund" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              Refund
            </button>
          </div>
        </div>
      </div>

      {failedAction && (
        <p className="mt-3 text-xs text-muted-foreground">
          The last {failedAction} attempt failed. Retrying reuses the same
          idempotency key so a provider success that was not recorded locally
          cannot move money twice.{" "}
          <button
            type="button"
            onClick={() => startNewAttempt(failedAction)}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Start a new {failedAction} attempt
          </button>
        </p>
      )}

      {(payment.captures.length > 0 || payment.refunds.length > 0) && (
        <ul className="mt-3 space-y-1 border-t pt-2 text-xs text-muted-foreground">
          {payment.captures.map((capture) => (
            <li key={capture.id} className="flex justify-between gap-2">
              <span>Capture {capture.id}</span>
              <span>{formatMoney(capture.amount, currencyCode)}</span>
            </li>
          ))}
          {payment.refunds.map((refund) => (
            <li key={refund.id} className="flex justify-between gap-2">
              <span>
                Refund {refund.id} · {refund.status}
              </span>
              <span>{formatMoney(refund.amount, currencyCode)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
