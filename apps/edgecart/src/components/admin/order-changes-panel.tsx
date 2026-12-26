import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import type { OrderChangeDTO, OrderClaimDTO, OrderDTO, OrderExchangeDTO, OrderReturnDTO } from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { Loader2, RotateCcw } from "lucide-react";
import { useId, useState } from "react";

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
  const { api, storeId } = useAdminApi();
  const inputIdPrefix = useId();
  const enabled = Boolean(api && storeId);
  const { data: returnsData, refetch: mutateReturns } = useQuery<
    OrderReturnDTO[]
  >({
    queryKey: ["order-returns", storeId ?? "none", order.id],
    queryFn: () => api!.orderReturns.list(order.id),
    enabled,
  });
  const { data: claimsData, refetch: mutateClaims } = useQuery<OrderClaimDTO[]>({
    queryKey: ["order-claims", storeId ?? "none", order.id],
    queryFn: () => api!.orderClaims.list(order.id),
    enabled,
  });
  const { data: exchangesData, refetch: mutateExchanges } = useQuery<
    OrderExchangeDTO[]
  >({
    queryKey: ["order-exchanges", storeId ?? "none", order.id],
    queryFn: () => api!.orderExchanges.list(order.id),
    enabled,
  });

  const { data: changesData, refetch: mutateChanges } = useQuery<
    OrderChangeDTO[]
  >({
    queryKey: ["order-changes", storeId ?? "none", order.id],
    queryFn: () => api!.orderChanges.list(order.id),
    enabled,
  });

  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refundInput, setRefundInput] = useState<Record<string, string>>({});

  const returns = returnsData ?? [];
  const claims = claimsData ?? [];
  const exchanges = exchangesData ?? [];
  const changeStatus = new Map(
    (changesData ?? []).map((change) => [change.id, change.status])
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
      if (!api) throw new Error("Select a store first.");
      if (kind === "returns") {
        await api.orderReturns.create(order.id, { items });
      } else {
        await api.orderClaims.create(order.id, { items });
      }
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
      if (!api) throw new Error("Select a store first.");
      await api.orderChanges.confirm(changeId);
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
      if (!api) throw new Error("Select a store first.");
      const body = {
        items: items.map((item) => ({
          id: item.id,
          quantity: item.quantity,
        })),
      };
      if (kind === "returns") {
        await api.orderReturns.receive(id, body);
      } else {
        await api.orderClaims.receive(id, body);
      }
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
      if (!api) throw new Error("Select a store first.");
      if (kind === "returns") {
        await api.orderReturns.refund(id, { amount });
      } else {
        await api.orderClaims.refund(id, { amount });
      }
      await refresh();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="gap-3 p-4">
      <CardHeader className="flex flex-row items-center gap-2 p-0">
        <RotateCcw className="h-4 w-4" />
        <CardTitle>Returns &amp; claims</CardTitle>
      </CardHeader>

      {error && (
        <Alert
          variant="destructive"
          className="mt-2 border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
        >
          {error}
        </Alert>
      )}

      <div className="mt-3 space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">
          Select items for a new return or claim
        </p>
        {order.items.map((item) => {
          const inputId = `${inputIdPrefix}-quantity-${item.id}`;
          return (
            <Label
              key={item.id}
              htmlFor={inputId}
              className="flex items-center justify-between gap-3 font-normal leading-normal text-sm"
            >
              <span className="truncate">
                {item.title}
                <span className="ml-2 text-xs text-muted-foreground">
                  ordered {item.quantity}
                </span>
              </span>
              <Input
                id={inputId}
                value={quantities[item.id] ?? ""}
                onChange={(event) =>
                  setQuantities((current) => ({
                    ...current,
                    [item.id]: event.target.value,
                  }))
                }
                inputMode="numeric"
                placeholder="0"
                className="h-8 w-16 text-sm"
              />
            </Label>
          );
        })}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void create("returns")}
            disabled={busy !== null}
            className="gap-1.5 px-3 text-xs font-medium"
          >
            {busy === "create-returns" && (
              <Loader2 className="h-3 w-3 animate-spin" />
            )}
            Create return
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void create("claims")}
            disabled={busy !== null}
            className="gap-1.5 px-3 text-xs font-medium"
          >
            {busy === "create-claims" && (
              <Loader2 className="h-3 w-3 animate-spin" />
            )}
            Create claim
          </Button>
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
                    {formatMoney(entry.refundAmount, order.currencyCode)}
                  </p>
                </div>
                {entry.orderChangeId &&
                  changeStatus.get(entry.orderChangeId) === "requested" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => void confirmChange(entry.orderChangeId)}
                      disabled={busy !== null}
                      className="px-2.5 text-xs"
                    >
                      Confirm
                    </Button>
                  )}
              </div>
              {entry.orderChangeId &&
                changeStatus.get(entry.orderChangeId) === "confirmed" &&
                entry.status !== "canceled" &&
                entry.items.some(
                  (item) => item.quantity - item.receivedQuantity > 0
                ) && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    void receive(
                      "returns",
                      entry.id,
                      entry.items
                        .filter(
                          (item) =>
                            item.quantity - item.receivedQuantity > 0
                        )
                        .map((item) => ({
                          id: item.id,
                          quantity: item.quantity - item.receivedQuantity,
                        }))
                    )
                  }
                  disabled={busy !== null}
                  className="mt-2 px-2.5 text-xs"
                >
                  Receive all
                </Button>
              )}
              {(entry.status === "received" ||
                entry.status === "partially_received") && (
                  <div className="mt-2 flex items-end gap-2">
                    <Label
                      htmlFor={`${inputIdPrefix}-refund-${entry.id}`}
                      className="flex flex-col items-start gap-1 text-xs font-normal leading-normal text-muted-foreground"
                    >
                      Refund (minor units)
                      <Input
                        id={`${inputIdPrefix}-refund-${entry.id}`}
                        value={refundInput[entry.id] ?? ""}
                        onChange={(event) =>
                          setRefundInput((current) => ({
                            ...current,
                            [entry.id]: event.target.value,
                          }))
                        }
                        inputMode="numeric"
                        className="h-8 w-32 text-sm"
                      />
                    </Label>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() => void refund("returns", entry.id)}
                      disabled={busy !== null}
                      className="px-2.5 text-xs"
                    >
                      Record refund
                    </Button>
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
                    {formatMoney(entry.refundAmount, order.currencyCode)}
                  </p>
                </div>
                {entry.orderChangeId &&
                  changeStatus.get(entry.orderChangeId) === "requested" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => void confirmChange(entry.orderChangeId)}
                      disabled={busy !== null}
                      className="px-2.5 text-xs"
                    >
                      Confirm
                    </Button>
                  )}
                {entry.orderChangeId &&
                  changeStatus.get(entry.orderChangeId) === "confirmed" &&
                  entry.status !== "canceled" &&
                  entry.items.some(
                    (item) => item.quantity - item.receivedQuantity > 0
                  ) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() =>
                      void receive(
                        "claims",
                        entry.id,
                        entry.items
                          .filter(
                            (item) =>
                              item.quantity - item.receivedQuantity > 0
                          )
                          .map((item) => ({
                            id: item.id,
                            quantity:
                              item.quantity - item.receivedQuantity,
                          }))
                      )
                    }
                    disabled={busy !== null}
                    className="px-2.5 text-xs"
                  >
                    Receive all
                  </Button>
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
                refunded {formatMoney(entry.refundAmount, order.currencyCode)}
              </span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
