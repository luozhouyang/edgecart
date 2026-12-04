import type { EntityResponse, ListResponse } from "./common/pagination";

import type { ApiKeyCreatedDTO, ApiKeyDTO } from "./dto/api-key";
import type { ProductCategoryDTO, ProductCollectionDTO, ProductDTO, ProductVariantDTO } from "./dto/product";
import type { CustomerAddressDTO, CustomerDTO, CustomerGroupDTO } from "./dto/customer";
import type { CurrencyDTO } from "./dto/currency";
import type {
  InventoryItemDTO,
  InventoryLevelDTO,
  ProductVariantInventoryItemDTO,
  ReservationItemDTO,
  StockLocationDTO,
} from "./dto/inventory";
import type {
  FulfillmentSetDTO,
  ShippingOptionDTO,
  ShippingOptionTypeDTO,
  ShippingProfileDTO,
  ServiceZoneDTO,
} from "./dto/fulfillment";
import type { OrderChangeDTO, OrderClaimDTO, OrderExchangeDTO, OrderReturnDTO } from "./dto/order-change";
import type { OrderDTO } from "./dto/order";
import type { PaymentCollectionDTO, PaymentDTO } from "./dto/payment";
import type { PriceDTO, PriceListDTO } from "./dto/pricing";
import type { CampaignDTO, PromotionDTO, PromotionRuleDTO } from "./dto/promotion";
import type { MerchantRuleSetDTO } from "./dto/plugin";
import type { RegionDTO } from "./dto/region";
import type { SalesChannelDTO } from "./dto/sales-channel";
import type { StoreDTO } from "./dto/store";
import type { TaxRateDTO, TaxRateRuleDTO, TaxRegionDTO } from "./dto/tax";
import type { TranslationDTO } from "./dto/translation";
import type {
  WebhookDeliveryDTO,
  WebhookEndpointDTO,
} from "./dto/webhook";
import type { FulfillmentDTO } from "./dto/fulfillment";
import type { AuditLogDTO } from "./dto/observability";
import type { CartDTO } from "./dto/cart";

// --- entity responses -------------------------------------------------------

export type ProductEntityResponse = EntityResponse<"product", ProductDTO>;
export type ProductVariantEntityResponse = EntityResponse<
  "variant",
  ProductVariantDTO
>;
export type PriceEntityResponse = EntityResponse<"price", PriceDTO>;
export type PriceListEntityResponse = EntityResponse<
  "price_list",
  PriceListDTO
>;
export type CategoryEntityResponse = EntityResponse<
  "category",
  ProductCategoryDTO
>;
export type CollectionEntityResponse = EntityResponse<
  "collection",
  ProductCollectionDTO
>;
export type StoreEntityResponse = EntityResponse<"store", StoreDTO>;
export type RegionEntityResponse = EntityResponse<"region", RegionDTO>;
export type SalesChannelEntityResponse = EntityResponse<
  "sales_channel",
  SalesChannelDTO
>;
export type ApiKeyEntityResponse = EntityResponse<"api_key", ApiKeyDTO>;
export type ApiKeyCreatedEntityResponse = EntityResponse<
  "api_key",
  ApiKeyCreatedDTO
>;
export type CustomerEntityResponse = EntityResponse<"customer", CustomerDTO>;
export type CustomerAddressEntityResponse = EntityResponse<
  "address",
  CustomerAddressDTO
>;
export type CustomerGroupEntityResponse = EntityResponse<
  "customer_group",
  CustomerGroupDTO
>;
export type StockLocationEntityResponse = EntityResponse<
  "stock_location",
  StockLocationDTO
>;
export type InventoryItemEntityResponse = EntityResponse<
  "inventory_item",
  InventoryItemDTO
>;
export type InventoryLevelEntityResponse = EntityResponse<
  "inventory_level",
  InventoryLevelDTO
>;
export type ReservationEntityResponse = EntityResponse<
  "reservation",
  ReservationItemDTO
>;
export type InventoryItemLinkEntityResponse = EntityResponse<
  "inventory_item_link",
  ProductVariantInventoryItemDTO
>;
export type FulfillmentEntityResponse = EntityResponse<
  "fulfillment",
  FulfillmentDTO
>;
export type FulfillmentSetEntityResponse = EntityResponse<
  "fulfillment_set",
  FulfillmentSetDTO
>;
export type ServiceZoneEntityResponse = EntityResponse<
  "service_zone",
  ServiceZoneDTO
>;
export type ShippingProfileEntityResponse = EntityResponse<
  "shipping_profile",
  ShippingProfileDTO
>;
export type ShippingOptionTypeEntityResponse = EntityResponse<
  "shipping_option_type",
  ShippingOptionTypeDTO
>;
export type ShippingOptionEntityResponse = EntityResponse<
  "shipping_option",
  ShippingOptionDTO
>;
export type TaxRegionEntityResponse = EntityResponse<
  "tax_region",
  TaxRegionDTO
>;
export type TaxRateEntityResponse = EntityResponse<"tax_rate", TaxRateDTO>;
export type TaxRateRuleEntityResponse = EntityResponse<
  "tax_rate_rule",
  TaxRateRuleDTO
>;
export type TranslationsEntityResponse = EntityResponse<
  "translations",
  TranslationDTO[]
>;
export type CampaignEntityResponse = EntityResponse<"campaign", CampaignDTO>;
export type PromotionEntityResponse = EntityResponse<
  "promotion",
  PromotionDTO
>;
export type PromotionRuleEntityResponse = EntityResponse<
  "promotion_rule",
  PromotionRuleDTO
>;
export type MerchantRuleSetEntityResponse = EntityResponse<
  "merchant_rule_set",
  MerchantRuleSetDTO
>;
export type WebhookEndpointEntityResponse = EntityResponse<
  "webhook_endpoint",
  WebhookEndpointDTO
>;
export type OrderEntityResponse = EntityResponse<"order", OrderDTO>;
export type PaymentCollectionEntityResponse = EntityResponse<
  "payment_collection",
  PaymentCollectionDTO
>;
export type PaymentEntityResponse = EntityResponse<"payment", PaymentDTO>;
export type OrderReturnEntityResponse = EntityResponse<"return", OrderReturnDTO>;
export type OrderClaimEntityResponse = EntityResponse<"claim", OrderClaimDTO>;
export type OrderExchangeEntityResponse = EntityResponse<
  "exchange",
  OrderExchangeDTO
>;
export type OrderChangeEntityResponse = EntityResponse<
  "order_change",
  OrderChangeDTO
>;
export type CartEntityResponse = EntityResponse<"cart", CartDTO>;

/** `GET /store/customer` also returns `customer: null` before the buyer exists. */
export type StorefrontCustomerResponse = { customer: CustomerDTO | null };
export type StorefrontShippingOptionsResponse = {
  shipping_options: ShippingOptionDTO[];
};

// --- list responses ---------------------------------------------------------

export type ProductListResponse = ListResponse<"products", ProductDTO>;
export type OrderListResponse = ListResponse<"orders", OrderDTO>;
export type StoreListResponse = ListResponse<"stores", StoreDTO>;
export type CurrencyListResponse = ListResponse<"currencies", CurrencyDTO>;
export type RegionListResponse = ListResponse<"regions", RegionDTO>;
export type CategoryListResponse = ListResponse<
  "categories",
  ProductCategoryDTO
>;
export type CollectionListResponse = ListResponse<
  "collections",
  ProductCollectionDTO
>;
export type SalesChannelListResponse = ListResponse<
  "sales_channels",
  SalesChannelDTO
>;
export type ApiKeyListResponse = ListResponse<"api_keys", ApiKeyDTO>;
export type CustomerListResponse = ListResponse<"customers", CustomerDTO>;
export type CustomerGroupListResponse = ListResponse<
  "customer_groups",
  CustomerGroupDTO
>;
export type PriceListListResponse = ListResponse<"price_lists", PriceListDTO>;
export type PricesListResponse = ListResponse<"prices", PriceDTO>;
export type StockLocationListResponse = ListResponse<
  "stock_locations",
  StockLocationDTO
>;
export type InventoryItemListResponse = ListResponse<
  "inventory_items",
  InventoryItemDTO
>;
export type ReservationListResponse = ListResponse<
  "reservations",
  ReservationItemDTO
>;
export type ShippingOptionListResponse = ListResponse<
  "shipping_options",
  ShippingOptionDTO
>;
export type PaymentCollectionListResponse = ListResponse<
  "payment_collections",
  PaymentCollectionDTO
>;
export type PaymentListResponse = ListResponse<"payments", PaymentDTO>;
export type WebhookDeliveryListResponse = ListResponse<
  "webhook_deliveries",
  WebhookDeliveryDTO
>;
export type AuditLogListResponse = ListResponse<"audit_logs", AuditLogDTO>;
