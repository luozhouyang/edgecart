export interface LineTotals {
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  original_subtotal: number;
  original_total: number;
  original_tax_total: number;
}

/** Snapshot of the aggregate cart/order totals stored as JSON. */
export interface TotalsSnapshot {
  item_total: number;
  item_subtotal: number;
  item_tax_total: number;
  original_item_total: number;
  original_item_subtotal: number;
  original_item_tax_total: number;
  shipping_total: number;
  shipping_subtotal: number;
  shipping_tax_total: number;
  original_shipping_total: number;
  original_shipping_subtotal: number;
  original_shipping_tax_total: number;
  discount_total: number;
  discount_tax_total: number;
  gift_card_total: number;
  gift_card_tax_total: number;
  total: number;
  subtotal: number;
  tax_total: number;
}

/**
 * Adjustments can arrive either as service rows (`isTaxInclusive`) or as cart
 * DTOs (`is_tax_inclusive`); both dialects are accepted so totals stay
 * consistent regardless of which representation the caller holds.
 */
export interface TotalsAdjustment {
  amount: number;
  isTaxInclusive?: boolean;
  is_tax_inclusive?: boolean;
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
  return (
    adjustment.isTaxInclusive === true || adjustment.is_tax_inclusive === true
  );
}

/**
 * Integer minor-unit totals. Tax lines carry a percentage rate; tax is
 * rounded once per line, then summed, so no floating-point drift accumulates.
 */
export interface AggregateTotals {
  item_total: number;
  item_subtotal: number;
  item_tax_total: number;
  original_item_total: number;
  original_item_subtotal: number;
  original_item_tax_total: number;
  shipping_total: number;
  shipping_subtotal: number;
  shipping_tax_total: number;
  original_shipping_total: number;
  original_shipping_subtotal: number;
  original_shipping_tax_total: number;
  discount_total: number;
  discount_tax_total: number;
  gift_card_total: number;
  gift_card_tax_total: number;
  total: number;
  subtotal: number;
  tax_total: number;
}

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
  const itemTaxTotal = sum(items, (item) => item.tax_total);
  const originalItemSubtotal = sum(items, (item) => item.original_subtotal);
  const originalItemTotal = sum(items, (item) => item.original_total);
  const originalItemTaxTotal = sum(items, (item) => item.original_tax_total);

  const shippingSubtotal = sum(methods, (method) => method.subtotal);
  const shippingTotal = sum(methods, (method) => method.total);
  const shippingTaxTotal = sum(methods, (method) => method.tax_total);
  const originalShippingSubtotal = sum(
    methods,
    (method) => method.original_subtotal
  );
  const originalShippingTotal = sum(
    methods,
    (method) => method.original_total
  );
  const originalShippingTaxTotal = sum(
    methods,
    (method) => method.original_tax_total
  );

  return {
    item_total: itemTotal,
    item_subtotal: itemSubtotal,
    item_tax_total: itemTaxTotal,
    original_item_total: originalItemTotal,
    original_item_subtotal: originalItemSubtotal,
    original_item_tax_total: originalItemTaxTotal,
    shipping_total: shippingTotal,
    shipping_subtotal: shippingSubtotal,
    shipping_tax_total: shippingTaxTotal,
    original_shipping_total: originalShippingTotal,
    original_shipping_subtotal: originalShippingSubtotal,
    original_shipping_tax_total: originalShippingTaxTotal,
    discount_total:
      sum(items, (item) => item.discount_total) +
      sum(methods, (method) => method.discount_total),
    discount_tax_total: 0,
    gift_card_total: 0,
    gift_card_tax_total: 0,
    total: itemTotal + shippingTotal,
    subtotal: itemSubtotal + shippingSubtotal,
    tax_total: itemTaxTotal + shippingTaxTotal,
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
    discount_total: discountTotal,
    tax_total: taxTotal,
    total,
    original_subtotal: subtotal,
    original_total: originalTotal,
    original_tax_total: originalTaxTotal,
  };
}
