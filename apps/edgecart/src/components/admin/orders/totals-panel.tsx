import { formatMoney } from "@/lib/storefront/money";
import type { TotalsSnapshot } from "@edgecart/contract";

function Row({
  label,
  value,
  strong,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? "font-semibold" : ""}`}>
      <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

/**
 * Shared money breakdown for draft carts and staged order edits. Both shapes
 * extend `TotalsSnapshot`; the server is the only source of these amounts.
 */
export function TotalsPanel({
  totals,
  currencyCode,
  title = "Totals",
  differenceDue,
  note,
}: {
  totals: TotalsSnapshot;
  currencyCode: string;
  title?: string;
  differenceDue?: number;
  note?: string;
}) {
  return (
    <div className="rounded-lg border p-4">
      <h2 className="mb-2 text-sm font-semibold">{title}</h2>
      <dl className="space-y-1.5 text-sm">
        <Row
          label="Subtotal"
          value={formatMoney(totals.itemSubtotal, currencyCode)}
        />
        {totals.discountTotal > 0 && (
          <Row
            label="Discounts"
            value={`−${formatMoney(totals.discountTotal, currencyCode)}`}
          />
        )}
        {totals.giftCardTotal > 0 && (
          <Row
            label="Gift cards"
            value={`−${formatMoney(totals.giftCardTotal, currencyCode)}`}
          />
        )}
        {totals.shippingTotal > 0 && (
          <Row
            label="Shipping"
            value={formatMoney(totals.shippingTotal, currencyCode)}
          />
        )}
        <Row
          label="Tax"
          value={formatMoney(totals.taxTotal, currencyCode)}
        />
        <div className="flex justify-between gap-3 border-t pt-2 font-semibold">
          <dt>Total</dt>
          <dd>{formatMoney(totals.total, currencyCode)}</dd>
        </div>
        {differenceDue !== undefined && (
          <Row
            label="Difference due"
            value={formatMoney(differenceDue, currencyCode)}
            strong={differenceDue > 0}
          />
        )}
      </dl>
      {note && <p className="mt-2 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}
