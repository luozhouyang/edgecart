import { useConfirm } from "@/components/common/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAdminApi } from "@/hooks/use-admin-api";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  currencyDecimals,
  formatMoney,
  majorToMinor,
  minorToMajor,
} from "@/lib/storefront/money";
import type { PaymentCollectionDTO, PaymentDTO } from "@edgecart/contract";
import { Loader2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Row } from "./order-row";

/**
 * Mutations only render on an order page, which requires a selected store;
 * throwing here is a programming error, not a user-facing state.
 */
function useRequiredAdminApi() {
  const { api } = useAdminApi();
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

export function PaymentPanel({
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
  const confirm = useConfirm();
  const [error, setError] = useState("");
  const [cancelBusy, setCancelBusy] = useState(false);

  async function cancelOrder() {
    const shouldCancel = await confirm({
      title: "Cancel this order?",
      description: "Reservations will be released.",
      confirmLabel: "Cancel order",
      destructive: true,
    });
    if (!shouldCancel) {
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
        <Button
          type="button"
          variant="destructive"
          onClick={cancelOrder}
          disabled={cancelBusy}
          className="w-full"
        >
          {cancelBusy ? "Canceling..." : "Cancel order"}
        </Button>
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
  const confirm = useConfirm();
  const inputId = useId();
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
    const shouldRefund = await confirm({
      title: `Refund ${formatMoney(amount, currencyCode)}?`,
      description: "This moves money at the provider.",
      confirmLabel: "Refund",
      destructive: true,
    });
    if (!shouldRefund) {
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
          <Label
            htmlFor={`${inputId}-capture`}
            className="text-xs font-medium text-muted-foreground"
          >
            Capture amount
          </Label>
          <div className="flex gap-1.5">
            <Input
              id={`${inputId}-capture`}
              value={captureAmount}
              onChange={(event) => setCaptureAmount(event.target.value)}
              inputMode="decimal"
              disabled={capturable <= 0}
            />
            <Button
              type="button"
              onClick={submitCapture}
              disabled={busy !== null || capturable <= 0}
              className="px-3 text-xs"
            >
              {busy === "capture" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              Capture
            </Button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label
            htmlFor={`${inputId}-refund`}
            className="text-xs font-medium text-muted-foreground"
          >
            Refund amount
          </Label>
          <div className="flex gap-1.5">
            <Input
              id={`${inputId}-refund`}
              value={refundAmount}
              onChange={(event) => setRefundAmount(event.target.value)}
              inputMode="decimal"
              disabled={refundable <= 0}
            />
            <Button
              type="button"
              variant="destructive"
              onClick={submitRefund}
              disabled={busy !== null || refundable <= 0}
              className="px-3 text-xs"
            >
              {busy === "refund" && (
                <Loader2 className="h-3 w-3 animate-spin" />
              )}
              Refund
            </Button>
          </div>
        </div>
      </div>

      {failedAction && (
        <p className="mt-3 text-xs text-muted-foreground">
          The last {failedAction} attempt failed. Retrying reuses the same
          idempotency key so a provider success that was not recorded locally
          cannot move money twice.{" "}
          <Button
            type="button"
            variant="link"
            size="xs"
            onClick={() => startNewAttempt(failedAction)}
            className="h-auto p-0 font-medium text-foreground underline underline-offset-4"
          >
            Start a new {failedAction} attempt
          </Button>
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
