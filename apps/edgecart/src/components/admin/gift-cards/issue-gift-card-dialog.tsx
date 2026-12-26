import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/common/select-field";
import { adminErrorMessage } from "@/lib/admin/api";
import { majorToMinor } from "@/lib/storefront/money";
import type { AdminApi } from "@edgecart/admin-api";
import type {
  GiftCardIssuedDTO,
  StoreCurrencyDTO,
} from "@edgecart/contract";
import { useId, useRef, useState, type FormEvent } from "react";
import { CodeOnce } from "./code-once";

export function IssueGiftCardDialog({
  api,
  currencies,
  onClose,
  onIssued,
}: {
  api: AdminApi;
  currencies: StoreCurrencyDTO[];
  onClose: () => void;
  onIssued: () => Promise<unknown>;
}) {
  const amountId = useId();
  const currencyId = useId();
  const customerIdFieldId = useId();
  const expiresAtId = useId();
  const defaultCurrency =
    (currencies.find((entry) => entry.isDefault)?.currencyCode ??
      currencies[0]?.currencyCode ??
      "usd").toLowerCase();
  const [form, setForm] = useState({
    amount: "",
    currencyCode: defaultCurrency,
    customerId: "",
    expiresAt: "",
  });
  // One key per dialog attempt: retrying the same fields after a network
  // error reuses it, while editing the fields rotates it.
  const idempotencyKeyRef = useRef(crypto.randomUUID());
  const submittingRef = useRef(false);
  const [issued, setIssued] = useState<GiftCardIssuedDTO | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function updateField(key: keyof typeof form, value: string) {
    if (error) {
      // A previous attempt failed; the edited payload is a new operation.
      idempotencyKeyRef.current = crypto.randomUUID();
      setError(null);
    }
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || submittingRef.current) {
      return;
    }
    const currencyCode = form.currencyCode.trim().toLowerCase();
    const amount = majorToMinor(form.amount, currencyCode);
    if (!Number.isInteger(amount) || amount <= 0) {
      setError("Amount must be a positive number.");
      return;
    }
    if (!/^[a-z]{3}$/.test(currencyCode)) {
      setError("Currency must be a three-letter code such as usd.");
      return;
    }

    setError(null);
    setSaving(true);
    submittingRef.current = true;
    try {
      const result = await api.giftCards.issue(
        {
          amount,
          currencyCode,
          customerId: form.customerId.trim() || undefined,
          expiresAt: form.expiresAt
            ? new Date(form.expiresAt).toISOString()
            : undefined,
        },
        { idempotencyKey: idempotencyKeyRef.current }
      );
      setIssued(result);
      await onIssued();
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving && !issued) {
          onClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="w-[min(30rem,calc(100vw-2rem))] max-w-[min(30rem,calc(100vw-2rem))] p-5 sm:max-w-[min(30rem,calc(100vw-2rem))]"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader className="space-y-1 text-left">
            <DialogTitle className="text-lg font-semibold">
              Issue gift card
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              The amount is charged to the store&#39;s gift card liability, not
              to a customer.
            </DialogDescription>
          </DialogHeader>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {issued ? (
            <div className="space-y-4">
              {issued.code ? (
                <CodeOnce
                  code={issued.code}
                  label="Gift card code"
                  hint="This is the only time the full code is shown. Copy it or write it down before clicking Done."
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  This card was already issued. Reveal the code from the card
                  detail page if encryption is configured.
                </p>
              )}
              <Button type="button" size="lg" className="w-full" onClick={onClose}>
                Done
              </Button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={amountId} className="text-muted-foreground">
                    Amount
                  </Label>
                  <Input
                    id={amountId}
                    value={form.amount}
                    onChange={(event) =>
                      updateField("amount", event.target.value)
                    }
                    inputMode="decimal"
                    placeholder="50.00"
                    required
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={currencyId} className="text-muted-foreground">
                    Currency
                  </Label>
                  {currencies.length > 0 ? (
                    <SelectField
                      id={currencyId}
                      value={form.currencyCode}
                      onValueChange={(next) =>
                        updateField("currencyCode", next)
                      }
                      options={currencies.map((entry) => ({
                        value: entry.currencyCode.toLowerCase(),
                        label: `${entry.currencyCode.toUpperCase()}${
                          entry.isDefault ? " (default)" : ""
                        }`,
                      }))}
                    />
                  ) : (
                    <Input
                      id={currencyId}
                      value={form.currencyCode}
                      onChange={(event) =>
                        updateField("currencyCode", event.target.value)
                      }
                      maxLength={3}
                      required
                      className="uppercase"
                    />
                  )}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={customerIdFieldId} className="text-muted-foreground">
                  Customer ID (optional)
                </Label>
                <Input
                  id={customerIdFieldId}
                  value={form.customerId}
                  onChange={(event) =>
                    updateField("customerId", event.target.value)
                  }
                  placeholder="cus_..."
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={expiresAtId} className="text-muted-foreground">
                  Expires (optional)
                </Label>
                <Input
                  id={expiresAtId}
                  type="datetime-local"
                  value={form.expiresAt}
                  onChange={(event) =>
                    updateField("expiresAt", event.target.value)
                  }
                />
              </div>
              <DialogFooter className="mx-0 mb-0 justify-end rounded-none border-t bg-transparent p-0 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={onClose}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button type="submit" size="lg" disabled={saving}>
                  {saving ? "Issuing…" : "Issue card"}
                </Button>
              </DialogFooter>
            </>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
