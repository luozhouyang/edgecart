import { useAdminRequest } from "@/hooks/use-admin-orders";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import type {
  OrderChangeDTO,
  OrderClaimDTO,
  OrderDTO,
  OrderExchangeDTO,
  OrderReturnDTO,
} from "@edgecart/commerce";
import { Loader2, RotateCcw } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";

interface ReturnsResponse {
  returns: OrderReturnDTO[];
}
interface ClaimsResponse {
  claims: OrderClaimDTO[];
}
interface ExchangesResponse {
  exchanges: OrderExchangeDTO[];
}
interface ChangesResponse {
  order_changes: OrderChangeDTO[];
}

/**
 * Returns, claims and exchanges for one order. The API stages every request
 * as an order change; confirmation, receipt and refund are explicit steps so
 * money and inventory never move from a single click.
 */
export function OrderChangesPanel({
  order,
  onChanged,
}: {
  order: OrderDTO;
  onChanged: () => Promise<void> | void;
}) {
  const { request } = useAdminRequest();
  const { data: returnData, mutate: mutateReturns } = useSWR<ReturnsResponse>(
    request ? ["order-returns", order.id] : null,
    () => request!<ReturnsResponse>(`/orders/${order.id}/returns`),
    { revalidateOnFocus: false }
  );
  const { data: claimData, mutate: mutateClaims } = useSWR<ClaimsResponse>(
    request ? ["order-claims", order.id] : null,
    () => request!<ClaimsResponse>(`/orders/${order.id}/claims`),
    { revalidateOnFocus: false }
  );
  const { data: exchangeData, mutate: mutateExchanges } =
    useSWR<ExchangesResponse>(
      request ? ["order-exchanges", order.id] : null,
      () => request!<ExchangesResponse>(`/orders/${order.id}/exchanges`),
      { revalidateOnFocus: false }
    );

  const { data: changeData, mutate: mutateChanges } =
    useSWR<ChangesResponse>(
      request ? ["order-changes", order.id] : null,
      () => request!<ChangesResponse>(`/orders/${order.id}/order-changes`),
      { revalidateOnFocus: false }
    );

  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refundInput, setRefundInput] = useState<Record<string, string>>({});

  const returns = returnData?.returns ?? [];
  const claims = claimData?.claims ?? [];
  const exchanges = exchangeData?.exchanges ?? [];
  const changeStatus = new Map(
    (changeData?.order_changes ?? []).map((change) => [
      change.id,
      change.status,
    ])
  );

  async function refresh() {
    await Promise.all([
      mutateReturns(),
      mutateClaims(),
      mutateExchanges(),
      mutateChanges(),
    ]);
    await onChanged();
  }

  function selectedItems() {
    return order.items
      .map((item) => ({
        id: item.id,
        quantity: Number(quantities[item.id] ?? "0"),
      }))
      .filter((item) => Number.isInteger(item.quantity) && item.quantity > 0);
  }

  async function create(kind: "returns" | "claims") {
    const items = selectedItems();
    if (items.length === 0) {
      setError("Choose at least one item and quantity.");
      return;
    }
    setBusy(`create-${kind}`);
    setError(null);
    try {
      await request!(`/orders/${order.id}/${kind}`, { body: { items } });
      setQuantities({});
      await refresh();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  async function confirmChange(changeId: string | null) {
    if (!changeId) return;
    setBusy(`confirm-${changeId}`);
    setError(null);
    try {
      await request!(`/order-changes/${changeId}/confirm`, { method: "POST" });
      await refresh();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  async function receive(
    kind: "returns" | "claims",
    id: string,
    items: { id: string; quantity: number }[]
  ) {
    if (items.length === 0) return;
    setBusy(`receive-${id}`);
    setError(null);
    try {
      await request!(`/${kind}/${id}/receive`, {
        body: {
          items: items.map((item) => ({
            id: item.id,
            quantity: item.quantity,
          })),
        },
      });
      await refresh();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  async function refund(kind: "returns" | "claims", id: string) {
    const amount = Number(refundInput[id] ?? "");
    if (!Number.isInteger(amount) || amount <= 0) {
      setError("Refund amount must be a positive integer in minor units.");
      return;
    }
    setBusy(`refund-${id}`);
    setError(null);
    try {
      await request!(`/${kind}/${id}/refund`, { body: { amount } });
      await refresh();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <RotateCcw className="h-4 w-4" />
        <h2 className="text-sm font-semibold">Returns &amp; claims</h2>
      </div>

      {error && (
        <p className="mt-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="mt-3 space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">
          Select items for a new return or claim
        </p>
        {order.items.map((item) => (
          <label
            key={item.id}
            className="flex items-center justify-between gap-3 text-sm"
          >
            <span className="truncate">
              {item.title}
              <span className="ml-2 text-xs text-muted-foreground">
                ordered {item.quantity}
              </span>
            </span>
            <input
              value={quantities[item.id] ?? ""}
              onChange={(event) =>
                setQuantities((current) => ({
                  ...current,
                  [item.id]: event.target.value,
                }))
              }
              inputMode="numeric"
              placeholder="0"
              className="h-8 w-16 rounded-md border bg-transparent px-2 text-sm"
            />
          </label>
        ))}
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            onClick={() => void create("returns")}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-40"
          >
            {busy === "create-returns" && (
              <Loader2 className="h-3 w-3 animate-spin" />
            )}
            Create return
          </button>
          <button
            type="button"
            onClick={() => void create("claims")}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-40"
          >
            {busy === "create-claims" && (
              <Loader2 className="h-3 w-3 animate-spin" />
            )}
            Create claim
          </button>
        </div>
      </div>

      {returns.length > 0 && (
        <div className="mt-4 space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">
            Returns
            <span className="ml-2 font-normal">
              Record refund only books the amount; capture/refund money from the
              payment panel.
            </span>
          </h3>
          {returns.map((entry) => (
            <div key={entry.id} className="rounded-md border p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-medium">
                    {entry.status.replaceAll("_", " ")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {entry.items.length} line
                    {entry.items.length === 1 ? "" : "s"} · refunded{" "}
                    {formatMoney(entry.refund_amount, order.currency_code)}
                  </p>
                </div>
                {entry.order_change_id &&
                  changeStatus.get(entry.order_change_id) === "requested" && (
                    <button
                      type="button"
                      onClick={() => void confirmChange(entry.order_change_id)}
                      disabled={busy !== null}
                      className="rounded-md border px-2.5 py-1 text-xs disabled:opacity-40"
                    >
                      Confirm
                    </button>
                  )}
              </div>
              {entry.order_change_id &&
                changeStatus.get(entry.order_change_id) === "confirmed" &&
                entry.status !== "canceled" &&
                entry.items.some(
                  (item) => item.quantity - item.received_quantity > 0
                ) && (
                <button
                  type="button"
                  onClick={() =>
                    void receive(
                      "returns",
                      entry.id,
                      entry.items
                        .filter(
                          (item) =>
                            item.quantity - item.received_quantity > 0
                        )
                        .map((item) => ({
                          id: item.id,
                          quantity: item.quantity - item.received_quantity,
                        }))
                    )
                  }
                  disabled={busy !== null}
                  className="mt-2 rounded-md border px-2.5 py-1 text-xs disabled:opacity-40"
                >
                  Receive all
                </button>
              )}
              {(entry.status === "received" ||
                entry.status === "partially_received") && (
                  <div className="mt-2 flex items-end gap-2">
                    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                      Refund (minor units)
                      <input
                        value={refundInput[entry.id] ?? ""}
                        onChange={(event) =>
                          setRefundInput((current) => ({
                            ...current,
                            [entry.id]: event.target.value,
                          }))
                        }
                        inputMode="numeric"
                        className="h-8 w-32 rounded-md border bg-transparent px-2 text-sm"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => void refund("returns", entry.id)}
                      disabled={busy !== null}
                      className="rounded-md border border-destructive/40 px-2.5 py-1.5 text-xs text-destructive disabled:opacity-40"
                    >
                      Record refund
                    </button>
                  </div>
                )}
            </div>
          ))}
        </div>
      )}

      {claims.length > 0 && (
        <div className="mt-4 space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">Claims</h3>
          {claims.map((entry) => (
            <div key={entry.id} className="rounded-md border p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-medium">
                    {entry.type} · {entry.status.replaceAll("_", " ")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    refunded{" "}
                    {formatMoney(entry.refund_amount, order.currency_code)}
                  </p>
                </div>
                {entry.order_change_id &&
                  changeStatus.get(entry.order_change_id) === "requested" && (
                    <button
                      type="button"
                      onClick={() => void confirmChange(entry.order_change_id)}
                      disabled={busy !== null}
                      className="rounded-md border px-2.5 py-1 text-xs disabled:opacity-40"
                    >
                      Confirm
                    </button>
                  )}
                {entry.order_change_id &&
                  changeStatus.get(entry.order_change_id) === "confirmed" &&
                  entry.status !== "canceled" &&
                  entry.items.some(
                    (item) => item.quantity - item.received_quantity > 0
                  ) && (
                  <button
                    type="button"
                    onClick={() =>
                      void receive(
                        "claims",
                        entry.id,
                        entry.items
                          .filter(
                            (item) =>
                              item.quantity - item.received_quantity > 0
                          )
                          .map((item) => ({
                            id: item.id,
                            quantity:
                              item.quantity - item.received_quantity,
                          }))
                      )
                    }
                    disabled={busy !== null}
                    className="rounded-md border px-2.5 py-1 text-xs disabled:opacity-40"
                  >
                    Receive all
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {exchanges.length > 0 && (
        <div className="mt-4 space-y-1 text-sm">
          <h3 className="text-xs font-medium text-muted-foreground">
            Exchanges
          </h3>
          {exchanges.map((entry) => (
            <div key={entry.id} className="flex justify-between rounded-md border p-2">
              <span>{entry.status.replaceAll("_", " ")}</span>
              <span className="text-xs text-muted-foreground">
                refunded {formatMoney(entry.refund_amount, order.currency_code)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
