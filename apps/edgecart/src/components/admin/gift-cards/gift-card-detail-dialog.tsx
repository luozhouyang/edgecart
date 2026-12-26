import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useConfirm } from "@/components/common/confirm-dialog";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatDate } from "@/lib/admin/format-date";
import { formatMoney } from "@/lib/storefront/money";
import { useCurrentStore } from "@/hooks/use-stores";
import type { AdminApi } from "@edgecart/admin-api";
import type { GiftCardDetailDTO } from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { Check, Clock, Eye, RefreshCw, Slash } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { CodeOnce } from "./code-once";

export function GiftCardDetailDialog({
  api,
  giftCardId,
  onClose,
  onChanged,
}: {
  api: AdminApi;
  giftCardId: string;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
}) {
  const confirm = useConfirm();
  const { currentStoreId } = useCurrentStore();
  const extendExpiryId = useId();
  const [oneTimeCode, setOneTimeCode] = useState<{
    code: string;
    label: string;
    hint: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showExtend, setShowExtend] = useState(false);
  const [expiresAtInput, setExpiresAtInput] = useState("");

  const { data, error: loadError, refetch: mutate } =
    useQuery<GiftCardDetailDTO>({
      queryKey: ["admin-gift-card", currentStoreId ?? "none", giftCardId],
      queryFn: () => api.giftCards.get(giftCardId),
    });

  async function requestClose() {
    if (oneTimeCode) {
      const confirmed = await confirm({
        title: "This code will not be shown again. Close the dialog anyway?",
        confirmLabel: "Close",
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    onClose();
  }

  function toLocalInputValue(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return "";
    }
    const offset = date.getTimezoneOffset() * 60_000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 16);
  }

  function openExtendForm() {
    const current = data?.expiresAt ? new Date(data.expiresAt).getTime() : 0;
    const base = new Date(Math.max(current, Date.now()) + 30 * 86_400_000);
    setExpiresAtInput(toLocalInputValue(base.toISOString()));
    setShowExtend(true);
  }

  async function submitExtendExpiry(event: FormEvent) {
    event.preventDefault();
    const timestamp = new Date(expiresAtInput).getTime();
    if (!Number.isFinite(timestamp)) {
      setError("Enter a valid expiry date.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await api.giftCards.extendExpiry(giftCardId, {
        expiresAt: new Date(timestamp).toISOString(),
      });
      setShowExtend(false);
      await Promise.all([mutate(), onChanged()]);
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function run(action: "disable" | "enable" | "regenerate" | "reveal") {
    const promptText =
      action === "disable"
        ? "Disable this card? Its balance is kept but it cannot be spent."
        : action === "enable"
          ? "Enable this card? It can be spent again."
          : action === "regenerate"
            ? "Regenerate the code? The old code stops working immediately."
            : "Reveal the full gift card code? This action is recorded in the audit log.";
    const confirmed = await confirm({
      title: promptText,
      confirmLabel:
        action === "disable"
          ? "Disable"
          : action === "enable"
            ? "Enable"
            : action === "regenerate"
              ? "Regenerate"
              : "Reveal",
      destructive: action === "disable" || action === "regenerate",
    });
    if (!confirmed) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (action === "disable") {
        await api.giftCards.disable(giftCardId);
      } else if (action === "enable") {
        await api.giftCards.enable(giftCardId);
      } else if (action === "regenerate") {
        const result = await api.giftCards.regenerateCode(giftCardId);
        if (result.code) {
          setOneTimeCode({
            code: result.code,
            label: "New gift card code",
            hint: "The previous code stopped working immediately. Store this one safely.",
          });
        }
      } else {
        const result = await api.giftCards.revealCode(giftCardId);
        setOneTimeCode({
          code: result.code,
          label: "Gift card code",
          hint: "This reveal was recorded in the audit log. Store the code securely.",
        });
      }
      await Promise.all([mutate(), onChanged()]);
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  const card = data;
  const currencyCode = card?.currencyCode ?? "usd";

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          void requestClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] w-[min(44rem,calc(100vw-2rem))] max-w-[min(44rem,calc(100vw-2rem))] overflow-y-auto p-5 sm:max-w-[min(44rem,calc(100vw-2rem))]"
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <DialogHeader className="space-y-1 text-left">
              <DialogTitle className="text-lg font-semibold">
                {card ? `Card •••• ${card.codeLast4}` : "Gift card"}
              </DialogTitle>
              {card ? (
                <DialogDescription className="text-sm text-muted-foreground">
                  {card.status} ·{" "}
                  {formatMoney(card.balance, card.currencyCode)} of{" "}
                  {formatMoney(card.initialAmount, card.currencyCode)}{" "}
                  remaining
                </DialogDescription>
              ) : null}
            </DialogHeader>
            <Button
              type="button"
              variant="outline"
              onClick={() => void requestClose()}
            >
              Close
            </Button>
          </div>

          {(error || loadError) && (
            <Alert variant="destructive">
              <AlertDescription>
                {error ?? adminErrorMessage(loadError)}
              </AlertDescription>
            </Alert>
          )}

          {oneTimeCode ? (
            <CodeOnce
              code={oneTimeCode.code}
              label={oneTimeCode.label}
              hint={oneTimeCode.hint}
            />
          ) : null}

          {!card ? (
            <div className="h-40 animate-pulse rounded-md bg-muted" />
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-muted-foreground">Customer</dt>
                  <dd className="font-mono text-xs">
                    {card.customerId ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Order</dt>
                  <dd className="font-mono text-xs">{card.orderId ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Expires</dt>
                  <dd>{formatDate(card.expiresAt)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Created</dt>
                  <dd>{formatDate(card.createdAt)}</dd>
                </div>
              </dl>

              <div className="flex flex-wrap gap-2">
                {card.revealAvailable ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void run("reveal")}
                    disabled={busy}
                  >
                    <Eye className="h-3.5 w-3.5" /> Reveal code
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void run("regenerate")}
                  disabled={busy}
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Regenerate code
                </Button>
                {card.status === "active" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void run("disable")}
                    disabled={busy}
                    className="text-destructive"
                  >
                    <Slash className="h-3.5 w-3.5" /> Disable card
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void run("enable")}
                    disabled={busy}
                  >
                    <Check className="h-3.5 w-3.5" /> Enable card
                  </Button>
                )}
                {card.expiresAt ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={openExtendForm}
                    disabled={busy}
                  >
                    <Clock className="h-3.5 w-3.5" /> Extend expiry
                  </Button>
                ) : null}
              </div>
              {showExtend && card.expiresAt ? (
                <form
                  onSubmit={(event) => void submitExtendExpiry(event)}
                  className="flex flex-wrap items-end gap-2 rounded-md border p-3"
                >
                  <div className="flex flex-col gap-1">
                    <Label
                      htmlFor={extendExpiryId}
                      className="text-xs text-muted-foreground"
                    >
                      New expiry
                    </Label>
                    <Input
                      id={extendExpiryId}
                      type="datetime-local"
                      value={expiresAtInput}
                      onChange={(event) =>
                        setExpiresAtInput(event.target.value)
                      }
                      required
                    />
                  </div>
                  <Button type="submit" variant="outline" size="sm" disabled={busy}>
                    Save expiry
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowExtend(false)}
                    disabled={busy}
                  >
                    Cancel
                  </Button>
                </form>
              ) : null}
              {!card.revealAvailable ? (
                <p className="text-xs text-muted-foreground">
                  Reveal is unavailable: the card has no encrypted code copy.
                  Set <code>GIFT_CARD_ENCRYPTION_KEY</code> before issuing or
                  regenerating a code to enable it.
                </p>
              ) : null}

              <div className="overflow-hidden rounded-md border">
                <Table>
                  <TableHeader className="bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <TableRow>
                      <TableHead className="px-3 py-2">Type</TableHead>
                      <TableHead className="px-3 py-2">Amount</TableHead>
                      <TableHead className="px-3 py-2">Balance after</TableHead>
                      <TableHead className="px-3 py-2">Date</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody className="divide-y">
                    {card.transactions.length === 0 ? (
                      <TableRow>
                        <TableCell
                          colSpan={4}
                          className="px-3 py-4 text-muted-foreground"
                        >
                          No ledger entries.
                        </TableCell>
                      </TableRow>
                    ) : (
                      card.transactions.map((transaction) => (
                        <TableRow key={transaction.id}>
                          <TableCell className="px-3 py-2">
                            {transaction.type}
                          </TableCell>
                          <TableCell className="px-3 py-2">
                            {transaction.amount > 0 ? "+" : ""}
                            {formatMoney(transaction.amount, currencyCode)}
                          </TableCell>
                          <TableCell className="px-3 py-2">
                            {formatMoney(
                              transaction.balanceAfter,
                              currencyCode
                            )}
                          </TableCell>
                          <TableCell className="px-3 py-2 text-muted-foreground">
                            {new Date(transaction.createdAt).toLocaleString()}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
