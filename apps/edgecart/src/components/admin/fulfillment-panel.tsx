import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAdminApi } from "@/hooks/use-admin-api";
import { useOrderFulfillments } from "@/hooks/use-admin-orders";
import { adminErrorMessage } from "@/lib/admin/api";
import type { FulfillmentDTO, OrderDTO } from "@edgecart/contract";
import { Loader2, PackageCheck, Truck } from "lucide-react";
import { useState } from "react";

/**
 * Order fulfillment panel.
 *
 * Payments are authorized at checkout and captured separately, so fulfillment
 * is the step that actually ships goods. The server enforces the same
 * invariants the UI shows: you can only fulfill the unfulfilled remainder, a
 * fulfillment must be created before it can ship, shipping requires a
 * tracking number, and delivery requires a shipment first.
 */
export function FulfillmentPanel({
  order,
  onChanged,
}: {
  order: OrderDTO;
  onChanged: () => Promise<void>;
}) {
  const { api } = useAdminApi();
  const {
    fulfillments,
    error: loadError,
    isLoading,
    mutate: mutateFulfillments,
  } = useOrderFulfillments(order.id);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [tracking, setTracking] = useState<Record<string, string>>({});

  if (!api) {
    return null;
  }

  // Quantities are cumulative across the order's line versions, so the
  // remainder is what the admin may still put in a new fulfillment.
  const openItems = order.items
    .map((item) => ({
      id: item.id,
      title: item.title,
      variantTitle: item.variantTitle,
      remaining: item.quantity - item.fulfilledQuantity,
    }))
    .filter((item) => item.remaining > 0);
  const packed = fulfillments.filter(
    (fulfillment) => !fulfillment.shippedAt && !fulfillment.canceledAt
  );

  async function createFulfillment() {
    if (!api) return;
    setBusy("create");
    setError("");
    try {
      await api.orders.fulfillments.create(order.id, {
        items: openItems.map((item) => ({
          id: item.id,
          quantity: item.remaining,
        })),
      });
      await Promise.all([mutateFulfillments(), onChanged()]);
    } catch (err) {
      setError(adminErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function ship(fulfillment: FulfillmentDTO) {
    if (!api) return;
    const trackingNumber = (tracking[fulfillment.id] ?? "").trim();
    if (!trackingNumber) {
      setError("Enter a tracking number before marking a fulfillment shipped.");
      return;
    }
    setBusy(fulfillment.id);
    setError("");
    try {
      await api.fulfillments.ship(fulfillment.id, {
        trackingNumbers: [trackingNumber],
      });
      await Promise.all([mutateFulfillments(), onChanged()]);
    } catch (err) {
      setError(adminErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function deliver(fulfillment: FulfillmentDTO) {
    if (!api) return;
    setBusy(fulfillment.id);
    setError("");
    try {
      await api.fulfillments.deliver(fulfillment.id);
      await Promise.all([mutateFulfillments(), onChanged()]);
    } catch (err) {
      setError(adminErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <CardHeader className="border-b bg-muted/40 px-4 py-2.5">
        <CardTitle>Fulfillment</CardTitle>
      </CardHeader>

      <CardContent className="space-y-4 p-4">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">
            Loading fulfillments…
          </p>
        ) : loadError ? (
          <p className="text-sm text-destructive">
            {adminErrorMessage(loadError)}
          </p>
        ) : (
          <>
            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Status</dt>
                <dd>{order.fulfillmentStatus.replaceAll("_", " ")}</dd>
              </div>
              {openItems.length > 0 && (
                <div className="flex justify-between">
                  <dt className="text-muted-foreground">Open items</dt>
                  <dd>
                    {openItems.reduce(
                      (sum, item) => sum + item.remaining,
                      0
                    )}
                  </dd>
                </div>
              )}
            </dl>

            {fulfillments.length > 0 && (
              <ul className="space-y-2">
                {fulfillments.map((fulfillment) => (
                  <li
                    key={fulfillment.id}
                    className="space-y-2 rounded-md border px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {fulfillment.status.replaceAll("_", " ")}
                        {fulfillment.labels[0] && (
                          <span className="ml-2 text-muted-foreground">
                            {fulfillment.labels[0].trackingNumber}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-2">
                        {busy === fulfillment.id && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        {fulfillment.shippedAt &&
                          !fulfillment.deliveredAt &&
                          !fulfillment.canceledAt && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() => deliver(fulfillment)}
                              disabled={busy !== null}
                              className="gap-1 px-2 py-1 text-xs font-medium"
                            >
                              <PackageCheck className="h-3 w-3" />
                              Mark delivered
                            </Button>
                          )}
                      </span>
                    </div>

                    {!fulfillment.shippedAt && !fulfillment.canceledAt && (
                      <div className="flex gap-1.5">
                        <Input
                          value={tracking[fulfillment.id] ?? ""}
                          onChange={(event) =>
                            setTracking((current) => ({
                              ...current,
                              [fulfillment.id]: event.target.value,
                            }))
                          }
                          placeholder="Tracking number"
                          className="h-8 text-sm"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => ship(fulfillment)}
                          disabled={
                            busy !== null ||
                            !(tracking[fulfillment.id] ?? "").trim()
                          }
                          className="gap-1 whitespace-nowrap px-2 py-1 text-xs font-medium"
                        >
                          <Truck className="h-3 w-3" />
                          Mark shipped
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {packed.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {packed.length} fulfillment
                {packed.length === 1 ? " is" : "s are"} packed but not
                shipped yet.
              </p>
            )}

            <Button
              type="button"
              size="lg"
              onClick={createFulfillment}
              disabled={busy !== null || openItems.length === 0}
              className="w-full gap-1"
            >
              {busy === "create" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Fulfill all open items
            </Button>

            {openItems.length === 0 && fulfillments.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Every item on this order has been fulfilled.
              </p>
            )}
          </>
        )}
      </CardContent>

      {error && (
        <Alert
          variant="destructive"
          className="mx-4 mb-4 border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
        >
          {error}
        </Alert>
      )}
    </Card>
  );
}
