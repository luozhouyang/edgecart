import type { EntityResponse, ListResponse } from "./common/pagination";

import type { ApiKeyCreatedDTO, ApiKeyDTO } from "./dto/api-key";
import type { ProductCategoryDTO, ProductCollectionDTO, ProductDTO, ProductVariantDTO } from "./dto/product";
import type { CustomerAddressDTO, CustomerDTO, CustomerGroupDTO, CustomerSegmentDTO } from "./dto/customer";
import type { CurrencyDTO } from "./dto/currency";
import type {
  InventoryItemDTO,
  InventoryItemVariantDTO,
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
import type { OrderDTO, OrderEditDTO } from "./dto/order";
import type { PaymentCollectionDTO, PaymentDTO } from "./dto/payment";
import type { PriceDTO, PriceListDTO } from "./dto/pricing";
import type { CampaignDTO, PromotionDTO, PromotionRuleDTO } from "./dto/promotion";
import type { MerchantRuleSetDTO } from "./dto/plugin";
import type { RegionDTO } from "./dto/region";
import type { SalesChannelDTO } from "./dto/sales-channel";
import type { StoreDTO, StoreLocaleDTO } from "./dto/store";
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
  "priceList",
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
export type StoreLocaleEntityResponse = EntityResponse<
  "locale",
  StoreLocaleDTO
>;
export type RegionEntityResponse = EntityResponse<"region", RegionDTO>;
export type SalesChannelEntityResponse = EntityResponse<
  "salesChannel",
  SalesChannelDTO
>;
export type ApiKeyEntityResponse = EntityResponse<"apiKey", ApiKeyDTO>;
export type ApiKeyCreatedEntityResponse = EntityResponse<
  "apiKey",
  ApiKeyCreatedDTO
>;
export type CustomerEntityResponse = EntityResponse<"customer", CustomerDTO>;
export type CustomerAddressEntityResponse = EntityResponse<
  "address",
  CustomerAddressDTO
>;
export type CustomerSegmentEntityResponse = EntityResponse<
  "customerSegment",
  CustomerSegmentDTO
>;
export type CustomerGroupEntityResponse = EntityResponse<
  "customerGroup",
  CustomerGroupDTO
>;
export type StockLocationEntityResponse = EntityResponse<
  "stockLocation",
  StockLocationDTO
>;
export type InventoryItemEntityResponse = EntityResponse<
  "inventoryItem",
  InventoryItemDTO
>;
export type InventoryLevelEntityResponse = EntityResponse<
  "inventoryLevel",
  InventoryLevelDTO
>;
export type ReservationEntityResponse = EntityResponse<
  "reservation",
  ReservationItemDTO
>;
export type InventoryItemLinkEntityResponse = EntityResponse<
  "inventoryItemLink",
  ProductVariantInventoryItemDTO
>;
export type FulfillmentEntityResponse = EntityResponse<
  "fulfillment",
  FulfillmentDTO
>;
export type FulfillmentSetEntityResponse = EntityResponse<
  "fulfillmentSet",
  FulfillmentSetDTO
>;
export type ServiceZoneEntityResponse = EntityResponse<
  "serviceZone",
  ServiceZoneDTO
>;
export type ShippingProfileEntityResponse = EntityResponse<
  "shippingProfile",
  ShippingProfileDTO
>;
export type ShippingOptionTypeEntityResponse = EntityResponse<
  "shippingOptionType",
  ShippingOptionTypeDTO
>;
export type ShippingOptionEntityResponse = EntityResponse<
  "shippingOption",
  ShippingOptionDTO
>;
export type TaxRegionEntityResponse = EntityResponse<
  "taxRegion",
  TaxRegionDTO
>;
export type TaxRateEntityResponse = EntityResponse<"taxRate", TaxRateDTO>;
export type TaxRateRuleEntityResponse = EntityResponse<
  "taxRateRule",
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
  "promotionRule",
  PromotionRuleDTO
>;
export type MerchantRuleSetEntityResponse = EntityResponse<
  "merchantRuleSet",
  MerchantRuleSetDTO
>;
export type WebhookEndpointEntityResponse = EntityResponse<
  "webhookEndpoint",
  WebhookEndpointDTO
>;
export type OrderEntityResponse = EntityResponse<"order", OrderDTO>;
export type OrderEditEntityResponse = EntityResponse<
  "orderEdit",
  OrderEditDTO
>;
export type PaymentCollectionEntityResponse = EntityResponse<
  "paymentCollection",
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
  "orderChange",
  OrderChangeDTO
>;
export type CartEntityResponse = EntityResponse<"cart", CartDTO>;

/** `GET /store/customer` also returns `customer: null` before the buyer exists. */
export type StorefrontCustomerResponse = { customer: CustomerDTO | null };
export type StorefrontShippingOptionsResponse = {
  shippingOptions: ShippingOptionDTO[];
};

// --- list responses ---------------------------------------------------------

export type ProductListResponse = ListResponse<"products", ProductDTO>;
export type OrderListResponse = ListResponse<"orders", OrderDTO>;
export type StoreListResponse = ListResponse<"stores", StoreDTO>;
export type StoreLocaleListResponse = { locales: StoreLocaleDTO[] };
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
  "salesChannels",
  SalesChannelDTO
>;
export type ApiKeyListResponse = ListResponse<"apiKeys", ApiKeyDTO>;
export type CustomerListResponse = ListResponse<"customers", CustomerDTO>;
export type CustomerGroupListResponse = ListResponse<
  "customerGroups",
  CustomerGroupDTO
>;
export type CustomerSegmentListResponse = ListResponse<
  "customerSegments",
  CustomerSegmentDTO
>;
export type PriceListListResponse = ListResponse<"priceLists", PriceListDTO>;
export type PricesListResponse = ListResponse<"prices", PriceDTO>;
export type StockLocationListResponse = ListResponse<
  "stockLocations",
  StockLocationDTO
>;
export type InventoryItemListResponse = ListResponse<
  "inventoryItems",
  InventoryItemDTO
>;
export type InventoryItemVariantListResponse = {
  variants: InventoryItemVariantDTO[];
};
export type ReservationListResponse = ListResponse<
  "reservations",
  ReservationItemDTO
>;
export type ShippingOptionListResponse = ListResponse<
  "shippingOptions",
  ShippingOptionDTO
>;
export type PaymentCollectionListResponse = ListResponse<
  "paymentCollections",
  PaymentCollectionDTO
>;
export type PaymentListResponse = ListResponse<"payments", PaymentDTO>;
export type WebhookDeliveryListResponse = ListResponse<
  "webhookDeliveries",
  WebhookDeliveryDTO
>;
export type AuditLogListResponse = ListResponse<"auditLogs", AuditLogDTO>;
