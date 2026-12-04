import type { Metadata } from "../common/metadata";
import type { LineTotals, TotalsSnapshot } from "../common/totals";
import type { VariantOptionValue } from "../common/data";

export type OrderTotalsDTO = TotalsSnapshot;

export interface OrderAddressDTO {
  id: string;
  customerId: string | null;
  company: string | null;
  firstName: string | null;
  lastName: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  countryCode: string | null;
  province: string | null;
  postalCode: string | null;
  phone: string | null;
  metadata: Metadata;
}

export interface OrderAdjustmentDTO {
  id: string;
  code: string | null;
  promotionId: string | null;
  amount: number;
  isTaxInclusive: boolean;
  description: string | null;
  providerId: string | null;
}

export interface OrderTaxLineDTO {
  id: string;
  description: string | null;
  code: string | null;
  rate: number;
  providerId: string | null;
  taxRateId: string | null;
}

export interface OrderLineItemDTO extends LineTotals {
  id: string;
  orderId: string;
  version: number;
  title: string;
  subtitle: string | null;
  thumbnail: string | null;
  quantity: number;
  variantId: string | null;
  productId: string | null;
  productTitle: string | null;
  productDescription: string | null;
  productSubtitle: string | null;
  productType: string | null;
  productTypeId: string | null;
  productCollection: string | null;
  productHandle: string | null;
  variantSku: string | null;
  variantBarcode: string | null;
  variantTitle: string | null;
  variantOptionValues: VariantOptionValue[];
  requiresShipping: boolean;
  isDiscountable: boolean;
  isGiftcard: boolean;
  isTaxInclusive: boolean;
  isCustomPrice: boolean;
  compareAtUnitPrice: number | null;
  unitPrice: number;
  fulfilledQuantity: number;
  shippedQuantity: number;
  deliveredQuantity: number;
  returnRequestedQuantity: number;
  returnReceivedQuantity: number;
  returnDismissedQuantity: number;
  writtenOffQuantity: number;
  adjustments: OrderAdjustmentDTO[];
  taxLines: OrderTaxLineDTO[];
  metadata: Metadata;
}

export interface OrderShippingMethodDTO extends LineTotals {
  id: string;
  orderId: string;
  name: string;
  description: string | null;
  amount: number;
  isTaxInclusive: boolean;
  isCustomAmount: boolean;
  shippingOptionId: string | null;
  data: Metadata;
  adjustments: OrderAdjustmentDTO[];
  taxLines: OrderTaxLineDTO[];
  metadata: Metadata;
}

export interface OrderSummaryDTO {
  id: string;
  orderId: string;
  version: number;
  totals: OrderTotalsDTO;
}

export interface OrderDTO extends OrderTotalsDTO {
  id: string;
  cartId: string;
  displayId: number;
  customDisplayId: string | null;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  version: number;
  isDraftOrder: boolean;
  regionId: string | null;
  customerId: string | null;
  salesChannelId: string | null;
  email: string | null;
  currencyCode: string;
  locale: string | null;
  noNotification: boolean | null;
  canceledAt: string | null;
  shippingAddressId: string | null;
  billingAddressId: string | null;
  shippingAddress: OrderAddressDTO | null;
  billingAddress: OrderAddressDTO | null;
  items: OrderLineItemDTO[];
  shippingMethods: OrderShippingMethodDTO[];
  summary: OrderSummaryDTO | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  /**
   * Bearer token for guest order reads. Only present in the cart completion
   * response; admin and list responses never expose it.
   */
  guestToken?: string;
}
