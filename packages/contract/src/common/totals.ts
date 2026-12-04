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
