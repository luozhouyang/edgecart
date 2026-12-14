export interface LineTotals {
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  originalSubtotal: number;
  originalTotal: number;
  originalTaxTotal: number;
}

/** Snapshot of the aggregate cart/order totals stored as JSON. */
export interface TotalsSnapshot {
  itemTotal: number;
  itemSubtotal: number;
  itemTaxTotal: number;
  originalItemTotal: number;
  originalItemSubtotal: number;
  originalItemTaxTotal: number;
  shippingTotal: number;
  shippingSubtotal: number;
  shippingTaxTotal: number;
  originalShippingTotal: number;
  originalShippingSubtotal: number;
  originalShippingTaxTotal: number;
  discountTotal: number;
  discountTaxTotal: number;
  giftCardTotal: number;
  giftCardTaxTotal: number;
  total: number;
  subtotal: number;
  taxTotal: number;
  /**
   * Amount still owed after an order edit. Only written on snapshots that
   * came from a confirmed edit; checkout snapshots omit it.
   */
  differenceDue?: number;
}
