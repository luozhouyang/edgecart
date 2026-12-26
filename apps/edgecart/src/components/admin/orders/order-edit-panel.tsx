import { LoadMoreButton } from "@/components/admin/load-more-button";
import { useConfirm } from "@/components/common/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAdminApi } from "@/hooks/use-admin-api";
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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Loader2, Pencil } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { AddressForm } from "./address-form";
import { TotalsPanel } from "./totals-panel";
import { VariantPicker } from "./variant-picker";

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
  const { api, storeId } = useAdminApi();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const ordersApi = api?.orders ?? null;
  const editKey = ["admin-order-edit", storeId ?? "none", order.id] as const;

  const {
    data: edit,
    error: editError,
    isLoading: editLoading,
    refetch: refetchEdit,
  } = useQuery<OrderEditDTO | null>({
    queryKey: editKey,
    queryFn: async () => {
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
    enabled: Boolean(ordersApi && storeId),
  });

  const shippingList = useLoadMoreList<ShippingOptionDTO>({
    key: storeId ? ["admin-edit-shipping-options", storeId] : null,
    fetchPage: async (offset, limit) => {
      if (!api) return { items: [], count: 0 };
      const body = await api.shippingOptions.list({ limit, offset });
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
      await Promise.all([refetchEdit(), onChanged()]);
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
      queryClient.setQueryData(editKey, created);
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
      queryClient.setQueryData(editKey, updated);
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
    const shouldConfirm = await confirm({
      title: `Apply this edit to order #${order.displayId}?`,
      description: `This writes order version ${edit.change.version + 1}.`,
      confirmLabel: "Confirm edit",
    });
    if (!shouldConfirm) {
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
      await Promise.all([refetchEdit(), onChanged()]);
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
    const shouldCancel = await confirm({
      title: "Cancel this edit?",
      description:
        "Staged changes are discarded and the order stays as it is.",
      confirmLabel: "Cancel edit",
      destructive: true,
    });
    if (!shouldCancel) {
      return;
    }
    setBusy("cancel");
    setActionError(null);
    setNotice(null);
    try {
      await orders.edits.cancel(edit.change.id);
      queryClient.setQueryData(editKey, null);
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
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => void refetchEdit()}
          className="border-destructive/40"
        >
          Retry
        </Button>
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
            <Button
              type="button"
              variant="outline"
              onClick={() => void startEdit()}
              disabled={blockedReason !== null || busy !== null}
              title={blockedReason ?? undefined}
            >
              {busy === "start" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Edit order
            </Button>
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
                  <div className="flex flex-col gap-1 text-sm">
                    <Label
                      htmlFor="edit-manual-amount"
                      className="text-xs font-normal text-muted-foreground"
                    >
                      Amount
                    </Label>
                    <Input
                      id="edit-manual-amount"
                      value={manualAmount}
                      onChange={(event) => setManualAmount(event.target.value)}
                      inputMode="decimal"
                      className="w-32"
                    />
                  </div>
                  <Button type="submit" disabled={busy !== null}>
                    {busy === "manual" && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    Record manual payment
                  </Button>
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
  const selectedShippingOptionId =
    edit.cart.shippingMethods.length === 1
      ? (edit.cart.shippingMethods[0]?.shippingOptionId ?? "")
      : "";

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
          <Badge variant="outline" className="bg-background">
            staged on v{edit.change.version}
          </Badge>
        </div>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => void cancelEdit()}
          disabled={busy !== null}
        >
          Cancel edit
        </Button>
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
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => void refreshAll()}
              disabled={busy !== null}
              className="border-amber-700/40"
            >
              {busy === "refresh" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              Refresh order and edit
            </Button>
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
            <Table className="text-sm">
              <TableHeader className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-4 py-2 text-muted-foreground">
                    Item
                  </TableHead>
                  <TableHead className="px-4 py-2 text-right text-muted-foreground">
                    Original
                  </TableHead>
                  <TableHead className="px-4 py-2 text-right text-muted-foreground">
                    Unit
                  </TableHead>
                  <TableHead className="px-4 py-2 text-right text-muted-foreground">
                    Qty
                  </TableHead>
                  <TableHead className="px-4 py-2 text-right text-muted-foreground">
                    Total
                  </TableHead>
                  <TableHead className="px-4 py-2" />
                </TableRow>
              </TableHeader>
              <TableBody>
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
              </TableBody>
            </Table>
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
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() =>
                      void stage("shipping", () =>
                        orders.edits.addAction(changeId, {
                          action: "remove_shipping_method",
                        })
                      )
                    }
                    disabled={stagingDisabled}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    Remove shipping method
                  </Button>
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
                <RadioGroup
                  value={selectedShippingOptionId}
                  onValueChange={(next) => {
                    if (typeof next === "string" && next) {
                      void stage("shipping", () =>
                        orders.edits.addAction(changeId, {
                          action: "set_shipping_method",
                          shippingOptionId: next,
                        })
                      );
                    }
                  }}
                  className="space-y-2"
                >
                  {shippingOptions.map((option) => {
                    const amount = shippingOptionAmount(option, currencyCode);
                    const unavailable = amount === null;
                    const selected = selectedShippingOptionId === option.id;
                    const radioId = `edit-shipping-option-${option.id}`;
                    return (
                      <Label
                        key={option.id}
                        htmlFor={radioId}
                        className={`flex items-center justify-between rounded-md border p-2.5 text-sm font-normal ${unavailable ? "opacity-60" : "cursor-pointer"} ${selected ? "border-foreground" : ""}`}
                      >
                        <span className="flex items-center gap-2">
                          <RadioGroupItem
                            id={radioId}
                            value={option.id}
                            disabled={stagingDisabled || unavailable}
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
                      </Label>
                    );
                  })}
                </RadioGroup>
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
            <div className="flex flex-col gap-1 text-sm">
              <Label
                htmlFor="edit-customer-email"
                className="font-normal text-muted-foreground"
              >
                Email
              </Label>
              <Input
                id="edit-customer-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                maxLength={320}
                disabled={stagingDisabled}
              />
            </div>
            <Button
              type="submit"
              variant="outline"
              disabled={stagingDisabled || !email.trim()}
            >
              Stage email
            </Button>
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
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        void stage("promotion", () =>
                          orders.edits.addAction(changeId, {
                            action: "remove_promotion",
                            promotionId: promotion.id,
                          })
                        )
                      }
                      disabled={stagingDisabled}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      Remove
                    </Button>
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
              <div className="flex flex-1 flex-col gap-1 text-sm">
                <Label
                  htmlFor="edit-promotion-code"
                  className="font-normal text-muted-foreground"
                >
                  Discount code
                </Label>
                <Input
                  id="edit-promotion-code"
                  value={promotionCode}
                  onChange={(event) => setPromotionCode(event.target.value)}
                  maxLength={64}
                  disabled={stagingDisabled}
                  className="uppercase"
                />
              </div>
              <Button
                type="submit"
                variant="outline"
                disabled={stagingDisabled || !promotionCode.trim()}
              >
                Apply
              </Button>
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
            <Button
              type="button"
              variant="outline"
              onClick={() => void cancelEdit()}
              disabled={busy !== null}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => void confirmEdit()}
              disabled={busy !== null || versionMismatch || blockedReason !== null}
              title={
                versionMismatch
                  ? "Refresh or cancel the edit before confirming."
                  : blockedReason ?? undefined
              }
            >
              {busy === "confirm" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Confirm edit
            </Button>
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
    <TableRow>
      <TableCell className="px-4 py-2.5">
        <span className="block">{item.title}</span>
        {item.variantTitle && (
          <span className="text-xs text-muted-foreground">
            {item.variantTitle}
          </span>
        )}
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right text-muted-foreground">
        {originalQuantity ?? "—"}
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right">
        {formatMoney(item.unitPrice, currencyCode)}
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right">
        <div className="flex items-center justify-end gap-1.5">
          <Input
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            inputMode="numeric"
            disabled={busy}
            className="w-16 text-right text-sm"
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => void onQuantity(parsed)}
            disabled={busy || !valid || parsed === item.quantity}
          >
            Update
          </Button>
        </div>
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right">
        {formatMoney(item.total, currencyCode)}
      </TableCell>
      <TableCell className="px-4 py-2.5 text-right">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => void onRemove()}
          disabled={busy}
          className="text-muted-foreground hover:text-destructive"
        >
          Remove
        </Button>
      </TableCell>
    </TableRow>
  );
}
