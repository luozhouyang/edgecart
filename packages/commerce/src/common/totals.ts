export interface LineTotals {
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  original_subtotal: number;
  original_total: number;
  original_tax_total: number;
}

export interface AmountTotalsInput {
  unitAmount: number;
  quantity: number;
  isTaxInclusive: boolean;
  adjustments: { amount: number }[];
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
  const taxable = Math.max(0, subtotal - discountTotal);
  const taxTotal = input.taxLines.reduce(
    (sum, line) => sum + taxAmount(taxable, line.rate, input.isTaxInclusive),
    0
  );
  const total = input.isTaxInclusive ? taxable : taxable + taxTotal;

  return {
    subtotal,
    discount_total: discountTotal,
    tax_total: taxTotal,
    total,
    original_subtotal: subtotal,
    original_total: subtotal + (input.isTaxInclusive ? 0 : taxTotal),
    original_tax_total: taxTotal,
  };
}
