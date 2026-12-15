import { LoadMoreButton } from "@/components/admin/load-more-button";
import { useAdminRequest } from "@/hooks/use-admin-request";
import { useLoadMoreList } from "@/hooks/use-load-more-list";
import { adminErrorMessage, AdminApiError } from "@/lib/admin/api";
import {
  currencyDecimals,
  formatMoney,
  majorToMinor,
  minorToMajor,
} from "@/lib/storefront/money";
import type {
  CartAddressRequest,
  CartLineItemDTO,
  OrderDTO,
  OrderEditDTO,
  PaymentCollectionDTO,
  ShippingOptionDTO,
} from "@edgecart/contract";
import { Link } from "@tanstack/react-router";
import { Loader2, Pencil } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";
import { AddressForm } from "./-address-form";
import { TotalsPanel } from "./-totals-panel";
import { VariantPicker } from "./-variant-picker";

interface ShippingOptionListResponse {
  shippingOptions: ShippingOptionDTO[];
  count: number;
  limit: number;
  offset: number;
}

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function shippingOptionAmount(
  option: ShippingOptionDTO,
  currencyCode: string
): number | null {
  return (
    option.calculatedPrice?.calculatedAmount ??
    option.prices.find(
      (price) =>
        price.currencyCode.toUpperCase() === currencyCode.toUpperCase()
    )?.amount ??
    null
  );
}

function editBlockedReason(order: OrderDTO): string | null {
  if (order.status === "draft") {
    return "Draft orders are edited from the draft editor.";
  }
  if (order.status === "canceled") {
    return "Canceled orders cannot be edited.";
  }
  if (order.status === "archived") {
    return "Archived orders cannot be edited.";
  }
  return null;
}

/**
 * Staged order editing. The API seeds a hidden cart from the current order
 * version; every action mutates that cart and only Confirm writes a new
 * order version. The order itself is not touched until then.
 */
export function OrderEditPanel({
  order,
  collection,
  onChanged,
}: {
  order: OrderDTO;
  collection: PaymentCollectionDTO | null;
  onChanged: () => Promise<void>;
}) {
  const { api, request, storeId } = useAdminRequest();
  const ordersApi = api?.orders ?? null;

  const {
    data: edit,
    error: editError,
    isLoading: editLoading,
    mutate: mutateEdit,
  } = useSWR<OrderEditDTO | null>(
    ordersApi && storeId ? ["admin-order-edit", storeId, order.id] : null,
    async () => {
      if (!ordersApi) {
        return null;
      }
      try {
        return await ordersApi.edits.getCurrent(order.id);
      } catch (cause) {
        if (cause instanceof AdminApiError && cause.status === 404) {
          return null;
        }
        throw cause;
      }
    },
    { revalidateOnFocus: false }
  );

  const shippingList = useLoadMoreList<ShippingOptionDTO>({
    key: storeId ? ["admin-edit-shipping-options", storeId] : null,
    fetchPage: async (offset, limit) => {
      if (!request) return { items: [], count: 0 };
      const body = await request<ShippingOptionListResponse>(
        `/shipping-options?limit=${limit}&offset=${offset}`
      );
      return { items: body.shippingOptions, count: body.count };
    },
  });
  const shippingOptions = shippingList.items;
  const shippingLoading = shippingList.isLoading;
  const shippingError = shippingList.error;

  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [promotionCode, setPromotionCode] = useState("");
  const [manualAmount, setManualAmount] = useState("");
  const manualKey = useRef(newKey());
  const confirmKey = useRef(newKey());

  const differenceDue = order.summary?.totals.differenceDue ?? 0;
  // Manual payments reduce the outstanding balance without rewriting the
  // edit summary, so cap the entry at what the collection has not captured.
  const manualDue = Math.min(
    differenceDue,
    Math.max(0, order.total - (collection?.capturedAmount ?? 0))
  );
  const currencyCode = order.currencyCode;
  const decimals = currencyDecimals(currencyCode);
  const orderTerminal =
    order.status === "canceled" || order.status === "archived";
  const collectionStatus = collection?.status;
  const collectionTerminal =
    collectionStatus === "completed" ||
    collectionStatus === "canceled" ||
    collectionStatus === "failed";
  const awaitingCapture =
    (collection?.authorizedAmount ?? 0) > (collection?.capturedAmount ?? 0);
  const manualPaymentBlockedReason = orderTerminal
    ? `Order is ${order.status.replaceAll("_", " ")}; manual payments are not available.`
    : collectionTerminal
      ? `Payment collection is ${collectionStatus?.replaceAll("_", " ")}; no further manual payments can be recorded.`
      : awaitingCapture
        ? "An authorized payment is awaiting capture. Use the Payment panel to capture it instead of recording a second payment."
        : null;

  useEffect(() => {
    setEmail(edit?.cart.email ?? "");
  }, [edit?.cart.email]);

  useEffect(() => {
    if (manualDue > 0) {
      setManualAmount(
        minorToMajor(manualDue, currencyCode).toFixed(decimals)
      );
    } else {
      setManualAmount("");
    }
  }, [manualDue, currencyCode, decimals]);

  if (!ordersApi) {
    return null;
  }
  // Non-null alias for the hoisted handlers below; control-flow narrowing
  // does not follow `ordersApi` into function declarations.
  const orders = ordersApi;

  const blockedReason = editBlockedReason(order);

  /**
   * Reloads the order and current edit. Returns the refresh error so a caller
   * recovering from a conflict cannot hide a failed refresh behind its own
   * message.
   */
  async function refreshAll(): Promise<string | null> {
    setBusy("refresh");
    setActionError(null);
    try {
      await Promise.all([mutateEdit(), onChanged()]);
      return null;
    } catch (cause) {
      const message = adminErrorMessage(cause);
      setActionError(message);
      return message;
    } finally {
      setBusy(null);
    }
  }

  async function startEdit() {
    if (blockedReason) return;
    setBusy("start");
    setActionError(null);
    setNotice(null);
    try {
      const created = await orders.edits.create(order.id);
      await mutateEdit(created, { revalidate: false });
      setNotice(
        "Edit started. Changes stay staged until you confirm; the order is unchanged."
      );
    } catch (cause) {
      if (cause instanceof AdminApiError && cause.status === 409) {
        // Another tab may have started an edit; load it instead of leaving
        // the admin with a dead-end error.
        const conflict = `${adminErrorMessage(cause)} Loading the current edit and order.`;
        const refreshError = await refreshAll();
        setActionError(
          refreshError
            ? `${conflict} That refresh also failed: ${refreshError}`
            : conflict
        );
      } else {
        setActionError(adminErrorMessage(cause));
      }
    } finally {
      setBusy(null);
    }
  }

  async function stage(
    key: string,
    action: () => Promise<OrderEditDTO>
  ): Promise<OrderEditDTO | null> {
    setBusy(key);
    setActionError(null);
    setNotice(null);
    try {
      const updated = await action();
      await mutateEdit(updated, { revalidate: false });
      return updated;
    } catch (cause) {
      if (cause instanceof AdminApiError && cause.status === 409) {
        const conflict = adminErrorMessage(cause);
        const refreshError = await refreshAll();
        setActionError(
          refreshError
            ? `${conflict} Refreshing the order and edit also failed: ${refreshError}`
            : conflict
        );
      } else {
        setActionError(adminErrorMessage(cause));
      }
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function confirmEdit() {
    if (!edit) return;
    if (
      !window.confirm(
        `Apply this edit to order #${order.displayId}? This writes order version ${
          edit.change.version + 1
        }.`
      )
    ) {
      return;
    }
    setBusy("confirm");
    setActionError(null);
    setNotice(null);
    try {
      const confirmed = await orders.edits.confirm(
        edit.change.id,
        { expectedVersion: edit.change.version },
        { idempotencyKey: confirmKey.current }
      );
      confirmKey.current = newKey();
      await Promise.all([mutateEdit(), onChanged()]);
      setNotice(
        `Edit confirmed. Order #${confirmed.displayId} is now version ${
          confirmed.version
        }; difference due ${formatMoney(
          confirmed.summary?.totals.differenceDue ?? 0,
          confirmed.currencyCode
        )}.`
      );
    } catch (cause) {
      if (cause instanceof AdminApiError && cause.status === 409) {
        const conflict =
          "This order changed since the edit was created, so the confirm was rejected and nothing was applied. Review the staged changes or cancel this edit and start again.";
        const refreshError = await refreshAll();
        setActionError(
          refreshError
            ? `${conflict} Refreshing the order and edit also failed: ${refreshError}`
            : `${conflict} The order and edit were refreshed.`
        );
      } else {
        setActionError(adminErrorMessage(cause));
      }
    } finally {
      setBusy(null);
    }
  }

  async function cancelEdit() {
    if (!edit) return;
    if (
      !window.confirm(
        "Cancel this edit? Staged changes are discarded and the order stays as it is."
      )
    ) {
      return;
    }
    setBusy("cancel");
    setActionError(null);
    setNotice(null);
    try {
      await orders.edits.cancel(edit.change.id);
      await mutateEdit(null, { revalidate: false });
      setNotice("Edit canceled. The order was not changed.");
    } catch (cause) {
      if (cause instanceof AdminApiError && cause.status === 409) {
        const conflict = adminErrorMessage(cause);
        const refreshError = await refreshAll();
        setActionError(
          refreshError
            ? `${conflict} Refreshing the order and edit also failed: ${refreshError}`
            : `${conflict} The order and edit were refreshed.`
        );
      } else {
        setActionError(adminErrorMessage(cause));
      }
    } finally {
      setBusy(null);
    }
  }

  async function recordManualPayment(event: FormEvent) {
    event.preventDefault();
    const amount = majorToMinor(manualAmount, currencyCode);
    if (!Number.isFinite(amount) || amount <= 0) {
      setActionError("Enter a manual payment amount greater than zero.");
      return;
    }
    if (amount > manualDue) {
      setActionError("The manual payment cannot exceed the balance due.");
      return;
    }
    setBusy("manual");
    setActionError(null);
    setNotice(null);
    try {
      await orders.recordManualPayment(
        order.id,
        { amount },
        { idempotencyKey: manualKey.current }
      );
      manualKey.current = newKey();
      await onChanged();
      setNotice(
        `Manual payment of ${formatMoney(
          amount,
          currencyCode
        )} recorded.`
      );
    } catch (cause) {
      setActionError(adminErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  if (editLoading) {
    return (
      <section className="rounded-lg border p-4 text-sm text-muted-foreground">
        Checking for an active order edit…
      </section>
    );
  }

  if (editError) {
    return (
      <section className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
        <p>{adminErrorMessage(editError)}</p>
        <button
          type="button"
          onClick={() => void mutateEdit()}
          className="rounded-md border border-destructive/40 px-3 py-1 text-xs"
        >
          Retry
        </button>
      </section>
    );
  }

  if (!edit) {
    return (
      <section className="rounded-lg border">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/40 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Pencil className="h-4 w-4" />
            <h2 className="text-sm font-semibold">Order editing</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {blockedReason && order.status === "draft" && (
              <Link
                to="/admin/orders/drafts/$id"
                params={{ id: order.id }}
                className="text-xs underline underline-offset-4"
              >
                Open draft editor
              </Link>
            )}
            <button
              type="button"
              onClick={() => void startEdit()}
              disabled={blockedReason !== null || busy !== null}
              title={blockedReason ?? undefined}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm disabled:opacity-40"
            >
              {busy === "start" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Edit order
            </button>
          </div>
        </div>

        <div className="space-y-3 p-4">
          <p className="text-sm text-muted-foreground">
            {blockedReason ??
              "Stage item, shipping, address and promotion changes on a working cart. Confirming writes a new order version and reprices the order."}
          </p>

          {notice && (
            <p className="rounded-md border border-emerald-600/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">
              {notice}
            </p>
          )}

          {manualDue > 0 &&
            order.paymentStatus !== "captured" &&
            (manualPaymentBlockedReason ? (
              <div className="space-y-1 rounded-md border p-3 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">
                    Balance from the last edit
                  </span>
                  <span>{formatMoney(manualDue, currencyCode)}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {manualPaymentBlockedReason}
                </p>
              </div>
            ) : (
              <form
                onSubmit={recordManualPayment}
                className="space-y-2 rounded-md border p-3"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                  <span className="font-medium">
                    Balance from the last edit
                  </span>
                  <span>{formatMoney(manualDue, currencyCode)}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Payment status is{" "}
                  {order.paymentStatus.replaceAll("_", " ")}. Record an offline
                  payment for the difference when money has been collected
                  outside the platform.
                </p>
                <div className="flex items-end gap-2">
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-xs text-muted-foreground">
                      Amount
                    </span>
                    <input
                      value={manualAmount}
                      onChange={(event) => setManualAmount(event.target.value)}
                      inputMode="decimal"
                      className="h-8 w-32 rounded-md border bg-transparent px-2"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busy !== null}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground disabled:opacity-40"
                  >
                    {busy === "manual" && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    Record manual payment
                  </button>
                </div>
              </form>
            ))}

          {actionError && (
            <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {actionError}
            </p>
          )}
        </div>
      </section>
    );
  }

  const changeId = edit.change.id;
  const versionMismatch = order.version !== edit.change.version;
  const alreadyPaid = Math.max(
    collection?.authorizedAmount ?? 0,
    collection?.capturedAmount ?? 0
  );
  const stagedDifferenceDue = Math.max(0, edit.cart.total - alreadyPaid);
  const stagingDisabled = busy !== null || blockedReason !== null;
  const addressBusy = busy === "shipping-address" || busy === "billing-address";

  async function saveAddress(
    kind: "set_shipping_address" | "set_billing_address",
    address: CartAddressRequest
  ) {
    await stage(kind, () =>
      orders.edits.addAction(changeId, {
        action: kind,
        address,
      })
    );
  }

  return (
    <section className="rounded-lg border">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/40 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Pencil className="h-4 w-4" />
          <h2 className="text-sm font-semibold">Editing order</h2>
          <span className="rounded-full border bg-background px-2 py-0.5 text-xs">
            staged on v{edit.change.version}
          </span>
        </div>
        <button
          type="button"
          onClick={() => void cancelEdit()}
          disabled={busy !== null}
          className="rounded-md border px-3 py-1 text-xs disabled:opacity-40"
        >
          Cancel edit
        </button>
      </div>

      <div className="space-y-5 p-4">
        {blockedReason && (
          <div className="space-y-2 rounded-md border border-amber-600/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
            <p>
              {blockedReason} Staging and confirmation are disabled. Cancel
              this edit to clean it up.
            </p>
          </div>
        )}

        {versionMismatch && (
          <div className="space-y-2 rounded-md border border-amber-600/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
            <p>
              The order moved to version {order.version} after this edit was
              created on version {edit.change.version}. Confirmation is
              disabled until the versions match; refresh after the other
              change finishes, or cancel and start a new edit.
            </p>
            <button
              type="button"
              onClick={() => void refreshAll()}
              disabled={busy !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-700/40 px-2.5 py-1 text-xs disabled:opacity-40"
            >
              {busy === "refresh" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              Refresh order and edit
            </button>
          </div>
        )}

        {notice && (
          <p className="rounded-md border border-emerald-600/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-200">
            {notice}
          </p>
        )}
        {actionError && (
          <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {actionError}
          </p>
        )}

        <div className="overflow-hidden rounded-lg border">
          <h3 className="border-b bg-muted/30 px-4 py-2 text-sm font-semibold">
            Staged items
          </h3>
          {edit.cart.items.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">
              Every line has been removed. Confirming would leave an empty
              order.
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-2">Item</th>
                  <th className="px-4 py-2 text-right">Original</th>
                  <th className="px-4 py-2 text-right">Unit</th>
                  <th className="px-4 py-2 text-right">Qty</th>
                  <th className="px-4 py-2 text-right">Total</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y">
                {edit.cart.items.map((item) => {
                  const originalId = item.metadata?.orderLineItemId;
                  const original =
                    typeof originalId === "string"
                      ? order.items.find((line) => line.id === originalId)
                      : undefined;
                  return (
                    <EditLineRow
                      key={item.id}
                      item={item}
                      originalQuantity={original?.quantity ?? null}
                      currencyCode={currencyCode}
                      busy={stagingDisabled}
                      onQuantity={(quantity) =>
                        stage("line", () =>
                          orders.edits.addAction(changeId, {
                            action: "set_quantity",
                            itemId: item.id,
                            quantity,
                          })
                        )
                      }
                      onRemove={() =>
                        stage("line", () =>
                          orders.edits.addAction(changeId, {
                            action: "remove_item",
                            itemId: item.id,
                          })
                        )
                      }
                    />
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="border-t p-4">
            <VariantPicker
              currencyCode={currencyCode}
              disabled={stagingDisabled}
              onAdd={async (variantId) => {
                const updated = await stage("line", () =>
                  orders.edits.addAction(changeId, {
                    action: "add_item",
                    variantId,
                    quantity: 1,
                  })
                );
                if (!updated) {
                  throw new Error("Could not add the item.");
                }
              }}
            />
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-lg border p-4">
            <h3 className="text-sm font-semibold">Shipping method</h3>
            {edit.cart.shippingMethods.length > 0 ? (
              <ul className="space-y-1.5 text-sm">
                {edit.cart.shippingMethods.map((method) => (
                  <li
                    key={method.id}
                    className="flex items-center justify-between gap-3"
                  >
                    <span>
                      {method.name}{" "}
                      <span className="text-muted-foreground">
                        {formatMoney(method.total, currencyCode)}
                      </span>
                    </span>
                  </li>
                ))}
                <li>
                  <button
                    type="button"
                    onClick={() =>
                      void stage("shipping", () =>
                        orders.edits.addAction(changeId, {
                          action: "remove_shipping_method",
                        })
                      )
                    }
                    disabled={stagingDisabled}
                    className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                  >
                    Remove shipping method
                  </button>
                </li>
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                No shipping method is staged.
              </p>
            )}
            {shippingLoading ? (
              <p className="text-sm text-muted-foreground">
                Loading shipping options…
              </p>
            ) : shippingError ? (
              <p className="text-sm text-destructive">
                Shipping options could not be loaded:{" "}
                {adminErrorMessage(shippingError)}
              </p>
            ) : shippingOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No shipping options are configured.
              </p>
            ) : (
              <>
                <ul className="space-y-2">
                  {shippingOptions.map((option) => {
                    const amount = shippingOptionAmount(option, currencyCode);
                    const unavailable = amount === null;
                    const selected =
                      edit.cart.shippingMethods.length === 1 &&
                      edit.cart.shippingMethods[0]?.shippingOptionId ===
                        option.id;
                    return (
                      <li key={option.id}>
                        <label className={`flex items-center justify-between rounded-md border p-2.5 text-sm has-[:checked]:border-foreground ${unavailable ? "opacity-60" : "cursor-pointer"}`}>
                          <span className="flex items-center gap-2">
                            <input
                              type="radio"
                              name="edit-shipping-option"
                              checked={selected}
                              disabled={stagingDisabled || unavailable}
                              onChange={() =>
                                void stage("shipping", () =>
                                  orders.edits.addAction(changeId, {
                                    action: "set_shipping_method",
                                    shippingOptionId: option.id,
                                  })
                                )
                              }
                            />
                            {option.name}
                          </span>
                          <span className="font-medium">
                            {unavailable
                              ? "Unavailable"
                              : amount === 0
                                ? "Free"
                                : formatMoney(amount, currencyCode)}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <LoadMoreButton
                  className="mt-2"
                  count={shippingList.count}
                  loaded={shippingOptions.length}
                  loading={shippingList.isLoadingMore}
                  onLoadMore={shippingList.loadMore}
                  label="shipping options"
                />
              </>
            )}
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (stagingDisabled || !email.trim()) return;
              void stage("email", () =>
                orders.edits.addAction(changeId, {
                  action: "set_email",
                  email: email.trim(),
                })
              );
            }}
            className="space-y-3 rounded-lg border p-4"
          >
            <h3 className="text-sm font-semibold">Customer email</h3>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-muted-foreground">Email</span>
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                maxLength={320}
                disabled={stagingDisabled}
                className="h-8 rounded-md border bg-transparent px-2 disabled:opacity-40"
              />
            </label>
            <button
              type="submit"
              disabled={stagingDisabled || !email.trim()}
              className="inline-flex h-8 items-center rounded-md border px-3 text-sm disabled:opacity-40"
            >
              Stage email
            </button>
            <p className="text-xs text-muted-foreground">
              Expected order version: {edit.change.version}. Current order
              version: {order.version}.
            </p>
          </form>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <AddressForm
            title="Staged shipping address"
            initial={edit.cart.shippingAddress}
            submitLabel="Stage shipping address"
            busy={addressBusy || stagingDisabled}
            onSubmit={(address) =>
              saveAddress("set_shipping_address", address)
            }
          />
          <AddressForm
            title="Staged billing address"
            initial={edit.cart.billingAddress}
            submitLabel="Stage billing address"
            busy={addressBusy || stagingDisabled}
            onSubmit={(address) =>
              saveAddress("set_billing_address", address)
            }
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-lg border p-4">
            <h3 className="text-sm font-semibold">Promotions</h3>
            {edit.cart.promotions.length > 0 && (
              <ul className="space-y-1.5 text-sm">
                {edit.cart.promotions.map((promotion) => (
                  <li
                    key={promotion.id}
                    className="flex items-center justify-between gap-2"
                  >
                    <span>
                      {promotion.code ?? promotion.id}{" "}
                      <span className="text-muted-foreground">
                        −{formatMoney(promotion.amount, currencyCode)}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void stage("promotion", () =>
                          orders.edits.addAction(changeId, {
                            action: "remove_promotion",
                            promotionId: promotion.id,
                          })
                        )
                      }
                      disabled={stagingDisabled}
                      className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (stagingDisabled || !promotionCode.trim()) return;
                void stage("promotion", async () => {
                  const updated = await orders.edits.addAction(changeId, {
                    action: "apply_promotion",
                    code: promotionCode.trim(),
                  });
                  setPromotionCode("");
                  return updated;
                });
              }}
              className="flex items-end gap-2"
            >
              <label className="flex flex-1 flex-col gap-1 text-sm">
                <span className="text-muted-foreground">Discount code</span>
                <input
                  value={promotionCode}
                  onChange={(event) => setPromotionCode(event.target.value)}
                  maxLength={64}
                  disabled={stagingDisabled}
                  className="h-8 rounded-md border bg-transparent px-2 uppercase disabled:opacity-40"
                />
              </label>
              <button
                type="submit"
                disabled={stagingDisabled || !promotionCode.trim()}
                className="inline-flex h-8 items-center rounded-md border px-3 text-sm disabled:opacity-40"
              >
                Apply
              </button>
            </form>
          </div>

          <TotalsPanel
            totals={edit.cart}
            currencyCode={currencyCode}
            title="Staged totals"
            differenceDue={stagedDifferenceDue}
            note={`Already paid: ${formatMoney(
              alreadyPaid,
              currencyCode
            )}. Difference due is recalculated when the edit is confirmed.`}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 p-4">
          <div className="text-sm">
            <p className="font-medium">
              Expected version: {edit.change.version}
            </p>
            <p className="text-xs text-muted-foreground">
              {edit.actions.length} staged action
              {edit.actions.length === 1 ? "" : "s"} · difference due{" "}
              {formatMoney(stagedDifferenceDue, currencyCode)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void cancelEdit()}
              disabled={busy !== null}
              className="rounded-md border px-3 py-1.5 text-sm disabled:opacity-40"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void confirmEdit()}
              disabled={busy !== null || versionMismatch || blockedReason !== null}
              title={
                versionMismatch
                  ? "Refresh or cancel the edit before confirming."
                  : blockedReason ?? undefined
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-40"
            >
              {busy === "confirm" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Confirm edit
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

function EditLineRow({
  item,
  originalQuantity,
  currencyCode,
  busy,
  onQuantity,
  onRemove,
}: {
  item: CartLineItemDTO;
  originalQuantity: number | null;
  currencyCode: string;
  busy: boolean;
  onQuantity: (quantity: number) => Promise<unknown>;
  onRemove: () => Promise<unknown>;
}) {
  const [quantity, setQuantity] = useState(String(item.quantity));

  useEffect(() => {
    setQuantity(String(item.quantity));
  }, [item.quantity]);

  const parsed = Number(quantity);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 10_000;

  return (
    <tr>
      <td className="px-4 py-2.5">
        <span className="block">{item.title}</span>
        {item.variantTitle && (
          <span className="text-xs text-muted-foreground">
            {item.variantTitle}
          </span>
        )}
      </td>
      <td className="px-4 py-2.5 text-right text-muted-foreground">
        {originalQuantity ?? "—"}
      </td>
      <td className="px-4 py-2.5 text-right">
        {formatMoney(item.unitPrice, currencyCode)}
      </td>
      <td className="px-4 py-2.5 text-right">
        <div className="flex items-center justify-end gap-1.5">
          <input
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            inputMode="numeric"
            disabled={busy}
            className="h-8 w-16 rounded-md border bg-transparent px-2 text-right text-sm disabled:opacity-40"
          />
          <button
            type="button"
            onClick={() => void onQuantity(parsed)}
            disabled={busy || !valid || parsed === item.quantity}
            className="rounded-md border px-2 py-1 text-xs disabled:opacity-40"
          >
            Update
          </button>
        </div>
      </td>
      <td className="px-4 py-2.5 text-right">
        {formatMoney(item.total, currencyCode)}
      </td>
      <td className="px-4 py-2.5 text-right">
        <button
          type="button"
          onClick={() => void onRemove()}
          disabled={busy}
          className="text-xs text-muted-foreground hover:text-destructive disabled:opacity-40"
        >
          Remove
        </button>
      </td>
    </tr>
  );
}
