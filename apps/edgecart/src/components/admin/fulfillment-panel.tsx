import {
  useAdminRequest,
  useOrderFulfillments,
} from "@/hooks/use-admin-orders";
import { adminErrorMessage } from "@/lib/admin/api";
import type { FulfillmentDTO, OrderDTO } from "@edgecart/commerce";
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
  const request = useAdminRequest().request;
  const {
    fulfillments,
    error: loadError,
    isLoading,
    mutate: mutateFulfillments,
  } = useOrderFulfillments(order.id);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [tracking, setTracking] = useState<Record<string, string>>({});

  if (!request) {
    return null;
  }

  // Quantities are cumulative across the order's line versions, so the
  // remainder is what the admin may still put in a new fulfillment.
  const openItems = order.items
    .map((item) => ({
      id: item.id,
      title: item.title,
      variantTitle: item.variant_title,
      remaining: item.quantity - item.fulfilled_quantity,
    }))
    .filter((item) => item.remaining > 0);
  const packed = fulfillments.filter(
    (fulfillment) => !fulfillment.shipped_at && !fulfillment.canceled_at
  );

  async function createFulfillment() {
    if (!request) return;
    setBusy("create");
    setError("");
    try {
      await request(`/orders/${order.id}/fulfillments`, {
        body: {
          items: openItems.map((item) => ({
            id: item.id,
            quantity: item.remaining,
          })),
        },
      });
      await Promise.all([mutateFulfillments(), onChanged()]);
    } catch (err) {
      setError(adminErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function ship(fulfillment: FulfillmentDTO) {
    if (!request) return;
    const trackingNumber = (tracking[fulfillment.id] ?? "").trim();
    if (!trackingNumber) {
      setError("Enter a tracking number before marking a fulfillment shipped.");
      return;
    }
    setBusy(fulfillment.id);
    setError("");
    try {
      await request(`/fulfillments/${fulfillment.id}/ship`, {
        body: { tracking_numbers: [trackingNumber] },
      });
      await Promise.all([mutateFulfillments(), onChanged()]);
    } catch (err) {
      setError(adminErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function deliver(fulfillment: FulfillmentDTO) {
    if (!request) return;
    setBusy(fulfillment.id);
    setError("");
    try {
      await request(`/fulfillments/${fulfillment.id}/deliver`, {
        body: {},
      });
      await Promise.all([mutateFulfillments(), onChanged()]);
    } catch (err) {
      setError(adminErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-lg border">
      <h2 className="border-b bg-muted/40 px-4 py-2.5 text-sm font-semibold">
        Fulfillment
      </h2>

      <div className="space-y-4 p-4">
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
                <dd>{order.fulfillment_status.replaceAll("_", " ")}</dd>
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
                            {fulfillment.labels[0].tracking_number}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-2">
                        {busy === fulfillment.id && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        {fulfillment.shipped_at &&
                          !fulfillment.delivered_at &&
                          !fulfillment.canceled_at && (
                            <button
                              type="button"
                              onClick={() => deliver(fulfillment)}
                              disabled={busy !== null}
                              className="inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium disabled:opacity-40"
                            >
                              <PackageCheck className="h-3 w-3" />
                              Mark delivered
                            </button>
                          )}
                      </span>
                    </div>

                    {!fulfillment.shipped_at && !fulfillment.canceled_at && (
                      <div className="flex gap-1.5">
                        <input
                          value={tracking[fulfillment.id] ?? ""}
                          onChange={(event) =>
                            setTracking((current) => ({
                              ...current,
                              [fulfillment.id]: event.target.value,
                            }))
                          }
                          placeholder="Tracking number"
                          className="h-8 w-full rounded-md border bg-transparent px-2 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => ship(fulfillment)}
                          disabled={
                            busy !== null ||
                            !(tracking[fulfillment.id] ?? "").trim()
                          }
                          className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 font-medium disabled:opacity-40"
                        >
                          <Truck className="h-3 w-3" />
                          Mark shipped
                        </button>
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

            <button
              type="button"
              onClick={createFulfillment}
              disabled={busy !== null || openItems.length === 0}
              className="inline-flex w-full items-center justify-center gap-1 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40"
            >
              {busy === "create" && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              Fulfill all open items
            </button>

            {openItems.length === 0 && fulfillments.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Every item on this order has been fulfilled.
              </p>
            )}
          </>
        )}
      </div>

      {error && (
        <p className="mx-4 mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
