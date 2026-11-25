import { ulid } from "ulid";

/**
 * Commerce entity IDs are `prefix_<ULID>`.
 *
 * The existing Better Auth IDs (`usr-<uuidv7>` etc.) are intentionally left
 * untouched; only new commerce tables use this format.
 */
export function newId(prefix: string): string {
  return `${prefix}_${ulid()}`;
}

export const ID_PREFIX = {
  store: "store",
  storeCurrency: "stocur",
  storeLocale: "stloc",
  storeMember: "stmem",
  region: "reg",
  regionCountry: "regcountry",
  currency: "cur",
  salesChannel: "sc",
  apiKey: "apk",
  product: "prod",
  productVariant: "variant",
  productOption: "opt",
  productOptionValue: "optval",
  productImage: "img",
  productCategory: "pcat",
  productCollection: "pcol",
  productTag: "ptag",
  productType: "ptyp",
  priceSet: "pset",
  price: "price",
  priceRule: "prule",
  priceList: "plist",
  priceListRule: "plrule",
  stockLocation: "sloc",
  stockLocationAddress: "slocaddr",
  inventoryItem: "iitem",
  inventoryLevel: "ilev",
  reservationItem: "resitem",
  customer: "cus",
  customerAddress: "cuaddr",
  cart: "cart",
  cartLineItem: "cali",
  cartAddress: "caaddr",
  cartShippingMethod: "casm",
  cartLineItemAdjustment: "calia",
  cartLineItemTaxLine: "calitl",
  cartShippingMethodAdjustment: "casma",
  cartShippingMethodTaxLine: "casmtl",
  order: "order",
  orderLineItem: "ordli",
  orderItem: "orditem",
  orderSummary: "ordsum",
  orderAddress: "ordaddr",
  orderShippingMethod: "ordsm",
  orderShipping: "ordspmv",
  orderTransaction: "ordtrx",
  orderLineItemAdjustment: "ordlia",
  orderLineItemTaxLine: "ordlitl",
  orderShippingMethodAdjustment: "ordsma",
  orderShippingMethodTaxLine: "ordsmtl",
  idempotencyKey: "idem",
  paymentCollection: "paycol",
  paymentSession: "payses",
  payment: "pay",
  capture: "cap",
  refund: "ref",
  paymentWebhookEvent: "payevt",
  fulfillmentSet: "fset",
  serviceZone: "serzone",
  shippingProfile: "shprof",
  shippingOptionType: "shotype",
  shippingOption: "shopt",
  shippingOptionPrice: "shopprice",
  fulfillment: "ful",
  fulfillmentItem: "fulitem",
  fulfillmentLabel: "fullabel",
  fulfillmentAddress: "fuladdr",
} as const;

export type IdPrefix = (typeof ID_PREFIX)[keyof typeof ID_PREFIX];
