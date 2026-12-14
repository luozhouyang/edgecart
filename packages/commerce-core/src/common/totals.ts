import type { LineTotals, TotalsSnapshot } from "@edgecart/contract";


/** Adjustment input; DTO and service rows share the camelCase field. */
export interface TotalsAdjustment {
  amount: number;
  isTaxInclusive?: boolean;
}

export interface AmountTotalsInput {
  unitAmount: number;
  quantity: number;
  isTaxInclusive: boolean;
  adjustments: TotalsAdjustment[];
  taxLines: { rate: number }[];
}

function taxAmount(amount: number, rate: number, inclusive: boolean): number {
  if (amount <= 0 || rate <= 0) {
    return 0;
  }
  if (inclusive) {
    return Math.round(amount - amount / (1 + rate / 100));
  }
  return Math.round((amount * rate) / 100);
}

/**
 * Sums tax per line. `inclusive` means the amount already contains the tax,
 * so the result is the tax portion inside it; otherwise it is the tax charged
 * on top of the amount.
 */
function sumTax(
  amount: number,
  taxLines: { rate: number }[],
  inclusive: boolean
): number {
  return taxLines.reduce(
    (sum, line) => sum + taxAmount(amount, line.rate, inclusive),
    0
  );
}

function isInclusiveAdjustment(adjustment: TotalsAdjustment): boolean {
  return adjustment.isTaxInclusive === true;
}

/**
 * Integer minor-unit totals. Tax lines carry a percentage rate; tax is
 * rounded once per line, then summed, so no floating-point drift accumulates.
 */
export type AggregateTotals = TotalsSnapshot;

export function computeAggregateTotals(
  items: LineTotals[],
  methods: LineTotals[]
): AggregateTotals {
  const sum = (
    rows: LineTotals[],
    pick: (row: LineTotals) => number
  ): number => rows.reduce((total, row) => total + pick(row), 0);

  const itemSubtotal = sum(items, (item) => item.subtotal);
  const itemTotal = sum(items, (item) => item.total);
  const itemTaxTotal = sum(items, (item) => item.taxTotal);
  const originalItemSubtotal = sum(items, (item) => item.originalSubtotal);
  const originalItemTotal = sum(items, (item) => item.originalTotal);
  const originalItemTaxTotal = sum(items, (item) => item.originalTaxTotal);

  const shippingSubtotal = sum(methods, (method) => method.subtotal);
  const shippingTotal = sum(methods, (method) => method.total);
  const shippingTaxTotal = sum(methods, (method) => method.taxTotal);
  const originalShippingSubtotal = sum(
    methods,
    (method) => method.originalSubtotal
  );
  const originalShippingTotal = sum(
    methods,
    (method) => method.originalTotal
  );
  const originalShippingTaxTotal = sum(
    methods,
    (method) => method.originalTaxTotal
  );

  return {
    itemTotal: itemTotal,
    itemSubtotal: itemSubtotal,
    itemTaxTotal: itemTaxTotal,
    originalItemTotal: originalItemTotal,
    originalItemSubtotal: originalItemSubtotal,
    originalItemTaxTotal: originalItemTaxTotal,
    shippingTotal: shippingTotal,
    shippingSubtotal: shippingSubtotal,
    shippingTaxTotal: shippingTaxTotal,
    originalShippingTotal: originalShippingTotal,
    originalShippingSubtotal: originalShippingSubtotal,
    originalShippingTaxTotal: originalShippingTaxTotal,
    discountTotal:
      sum(items, (item) => item.discountTotal) +
      sum(methods, (method) => method.discountTotal),
    discountTaxTotal: 0,
    giftCardTotal: 0,
    giftCardTaxTotal: 0,
    total: itemTotal + shippingTotal,
    subtotal: itemSubtotal + shippingSubtotal,
    taxTotal: itemTaxTotal + shippingTaxTotal,
  };
}

export function computeAmountTotals(input: AmountTotalsInput): LineTotals {
  const subtotal = input.unitAmount * input.quantity;
  const discountTotal = input.adjustments.reduce(
    (sum, adjustment) => sum + adjustment.amount,
    0
  );

  // "original" totals describe the line before any adjustment, so tax is
  // computed on the undiscounted subtotal, in the line's own tax basis.
  const originalTaxTotal = sumTax(
    subtotal,
    input.taxLines,
    input.isTaxInclusive
  );
  const originalTotal = input.isTaxInclusive
    ? subtotal
    : subtotal + originalTaxTotal;

  let taxable: number;
  let taxTotal: number;

  if (input.isTaxInclusive) {
    // The subtotal already contains tax, so bring tax-exclusive adjustments
    // up to a gross basis before subtracting them.
    const grossDiscountTotal = input.adjustments.reduce(
      (sum, adjustment) =>
        sum +
        (isInclusiveAdjustment(adjustment)
          ? adjustment.amount
          : adjustment.amount +
            sumTax(adjustment.amount, input.taxLines, false)),
      0
    );

    taxable = Math.max(0, subtotal - grossDiscountTotal);
    taxTotal = sumTax(taxable, input.taxLines, true);
  } else {
    // The subtotal is tax-exclusive, so reduce tax-inclusive adjustments to
    // their net portion before subtracting them.
    const netDiscountTotal = input.adjustments.reduce(
      (sum, adjustment) =>
        sum +
        (isInclusiveAdjustment(adjustment)
          ? adjustment.amount -
            sumTax(adjustment.amount, input.taxLines, true)
          : adjustment.amount),
      0
    );

    taxable = Math.max(0, subtotal - netDiscountTotal);
    taxTotal = sumTax(taxable, input.taxLines, false);
  }

  const total = input.isTaxInclusive ? taxable : taxable + taxTotal;

  return {
    subtotal,
    discountTotal: discountTotal,
    taxTotal: taxTotal,
    total,
    originalSubtotal: subtotal,
    originalTotal: originalTotal,
    originalTaxTotal: originalTaxTotal,
  };
}

/**
 * Snapshot totals for a non-edit order change (return, claim, exchange).
 * `differenceDue` is only meaningful on an edit summary; dropping it keeps a
 * stale value from leaking into later non-edit versions.
 */
export function totalsForChangeSnapshot(
  totals: TotalsSnapshot
): TotalsSnapshot {
  const snapshot: TotalsSnapshot = { ...totals };
  delete snapshot.differenceDue;
  return snapshot;
}
