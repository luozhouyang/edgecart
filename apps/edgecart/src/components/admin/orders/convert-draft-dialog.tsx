import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import type { DraftOrderDTO, OrderDTO } from "@edgecart/contract";
import { Loader2 } from "lucide-react";
import { useRef, useState, type CSSProperties, type FormEvent } from "react";

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function ConvertDraftDialog({
  draft,
  onClose,
  onConvert,
}: {
  draft: DraftOrderDTO;
  onClose: () => void;
  onConvert: (
    payment: "manual" | "pending",
    noNotification: boolean,
    idempotencyKey: string
  ) => Promise<OrderDTO>;
}) {
  const [payment, setPayment] = useState<"manual" | "pending">("manual");
  const [noNotification, setNoNotification] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef(newKey());
  const currencyCode = draft.cart.currencyCode;
  const zeroTotal = draft.cart.total === 0;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onConvert(payment, noNotification, key.current);
    } catch (cause) {
      setError(adminErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer
      open
      swipeDirection="right"
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose();
        }
      }}
    >
      <DrawerContent
        className="rounded-none"
        style={
          {
            "--drawer-content-width": "min(32rem, 100vw)",
          } as CSSProperties
        }
      >
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DrawerHeader className="space-y-1 border-b p-5">
            <DrawerTitle className="text-lg font-semibold">
              Convert draft
            </DrawerTitle>
            <DrawerDescription>
              The hidden cart becomes an order and the draft flag is cleared.
            </DrawerDescription>
          </DrawerHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Items</dt>
                <dd>{draft.cart.items.length}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Shipping</dt>
                <dd>
                  {draft.cart.shippingMethods
                    .map((method) => method.name)
                    .join(", ") || "None"}
                </dd>
              </div>
              <div className="flex justify-between border-t pt-2 font-semibold">
                <dt>Total</dt>
                <dd>{formatMoney(draft.cart.total, currencyCode)}</dd>
              </div>
            </dl>

            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">Payment</legend>
              <RadioGroup
                value={payment}
                onValueChange={(next) => {
                  if (next === "manual" || next === "pending") {
                    setPayment(next);
                  }
                }}
              >
                <Label
                  htmlFor="draft-payment-manual"
                  className="flex items-start gap-2 rounded-md border p-3 text-sm font-normal"
                >
                  <RadioGroupItem
                    id="draft-payment-manual"
                    value="manual"
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block font-medium">Manual payment</span>
                    <span className="block text-xs text-muted-foreground">
                      {zeroTotal
                        ? "The total is zero, so no money is collected; the order completes."
                        : "Records the full total as captured offline and completes the order."}
                    </span>
                  </span>
                </Label>
                <Label
                  htmlFor="draft-payment-pending"
                  className="flex items-start gap-2 rounded-md border p-3 text-sm font-normal"
                >
                  <RadioGroupItem
                    id="draft-payment-pending"
                    value="pending"
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block font-medium">Payment pending</span>
                    <span className="block text-xs text-muted-foreground">
                      {zeroTotal
                        ? "No payment collection is created for a zero total; the order stays unpaid."
                        : "Creates a payment collection and leaves the order unpaid for a later payment."}
                    </span>
                  </span>
                </Label>
              </RadioGroup>
            </fieldset>

            <div className="flex items-center gap-2 text-sm">
              <Checkbox
                id="draft-no-notification"
                checked={noNotification}
                onCheckedChange={(checked) =>
                  setNoNotification(checked === true)
                }
              />
              <Label
                htmlFor="draft-no-notification"
                className="font-normal"
              >
                Do not notify the customer
              </Label>
            </div>

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </div>

          <DrawerFooter className="flex-row items-center justify-end gap-2 border-t p-5">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Convert to order
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
