import type { AdminApiKeysResource } from "./resources/api-keys";
import type { AdminCampaignsResource } from "./resources/campaigns";
import type { AdminCategoriesResource } from "./resources/categories";
import type { AdminCollectionsResource } from "./resources/collections";
import type { AdminCurrenciesResource } from "./resources/currencies";
import type {
  AdminCustomerGroupsResource,
  AdminCustomerSegmentsResource,
  AdminCustomerStatsResource,
  AdminCustomersResource,
} from "./resources/customers";
import type { AdminDashboardResource } from "./resources/dashboard";
import type { AdminFulfillmentsResource } from "./resources/fulfillments";
import type { AdminFulfillmentSetsResource, AdminServiceZonesResource, AdminShippingOptionsResource, AdminShippingOptionTypesResource, AdminShippingProfilesResource } from "./resources/fulfillment";
import type { AdminGiftCardsResource } from "./resources/gift-cards";
import type { AdminInventoryItemsResource, AdminReservationsResource, AdminStockLocationsResource } from "./resources/inventory";
import type { AdminCommerceRuleSetsResource } from "./resources/commerce-rules";
import type { AdminMetafieldsResource } from "./resources/metafields";
import type { AdminObservabilityResource } from "./resources/observability";
import type { AdminOrderChangesResource, AdminOrderClaimsResource, AdminOrderExchangesResource, AdminOrderReturnsResource } from "./resources/order-changes";
import type { AdminOrdersResource } from "./resources/orders";
import type {
  AdminPaymentCollectionsResource,
} from "./resources/payment-collections";
import type { AdminPaymentsResource } from "./resources/payments";
import type { AdminPriceListsResource, AdminPricesResource } from "./resources/pricing";
import type { AdminProductsResource } from "./resources/products";
import type { AdminPromotionsResource } from "./resources/promotions";
import type { AdminRegionsResource } from "./resources/regions";
import type { AdminSalesChannelsResource } from "./resources/sales-channels";
import type { AdminStoresResource } from "./resources/stores";
import type { AdminTaxRateRulesResource, AdminTaxRatesResource, AdminTaxRegionsResource } from "./resources/tax";
import type { AdminTranslationsResource } from "./resources/translations";
import type { AdminWebhookDeliveriesResource, AdminWebhookEndpointsResource } from "./resources/webhooks";
import type { AdminMarketplaceResource } from "./resources/marketplace";
import type { AdminPluginRegistryResource } from "./resources/plugin-registry";
import type { AdminPluginsResource } from "./resources/plugins";
import type { AdminThemesResource } from "./resources/themes";
import type { AdminUploadsResource } from "./resources/uploads";
import type {
  StorefrontCategoriesResource,
  StorefrontCollectionsResource,
  StorefrontProductsResource,
  StorefrontRegionsResource,
  StorefrontStoreResource,
} from "./resources/storefront-catalog";
import type { StorefrontCartsResource } from "./resources/storefront-carts";
import type { StorefrontCustomersResource } from "./resources/storefront-customers";
import type { StorefrontOrdersResource } from "./resources/storefront-orders";
import type {
  StorefrontPaymentCollectionsResource,
  StorefrontPaymentProvidersResource,
} from "./resources/storefront-payments";
import type { StorefrontShippingOptionsResource } from "./resources/storefront-shipping";

export interface AdminApi {
  products: AdminProductsResource;

  orders: AdminOrdersResource;
  orderReturns: AdminOrderReturnsResource;
  orderClaims: AdminOrderClaimsResource;
  orderExchanges: AdminOrderExchangesResource;
  orderChanges: AdminOrderChangesResource;

  payments: AdminPaymentsResource;
  paymentCollections: AdminPaymentCollectionsResource;
  giftCards: AdminGiftCardsResource;
  fulfillments: AdminFulfillmentsResource;
  fulfillmentSets: AdminFulfillmentSetsResource;
  serviceZones: AdminServiceZonesResource;
  shippingProfiles: AdminShippingProfilesResource;
  shippingOptionTypes: AdminShippingOptionTypesResource;
  shippingOptions: AdminShippingOptionsResource;

  categories: AdminCategoriesResource;
  collections: AdminCollectionsResource;
  priceLists: AdminPriceListsResource;
  prices: AdminPricesResource;
  stockLocations: AdminStockLocationsResource;
  inventoryItems: AdminInventoryItemsResource;
  reservations: AdminReservationsResource;

  customers: AdminCustomersResource;
  customerGroups: AdminCustomerGroupsResource;
  customerSegments: AdminCustomerSegmentsResource;
  customerStats: AdminCustomerStatsResource;
  campaigns: AdminCampaignsResource;
  promotions: AdminPromotionsResource;
  translations: AdminTranslationsResource;

  stores: AdminStoresResource;
  regions: AdminRegionsResource;
  currencies: AdminCurrenciesResource;
  salesChannels: AdminSalesChannelsResource;
  apiKeys: AdminApiKeysResource;
  taxRegions: AdminTaxRegionsResource;
  taxRates: AdminTaxRatesResource;
  taxRateRules: AdminTaxRateRulesResource;

  dashboard: AdminDashboardResource;
  metafields: AdminMetafieldsResource;
  commerceRules: AdminCommerceRuleSetsResource;
  webhookEndpoints: AdminWebhookEndpointsResource;
  webhookDeliveries: AdminWebhookDeliveriesResource;
  observability: AdminObservabilityResource;

  plugins: AdminPluginsResource;
  pluginRegistry: AdminPluginRegistryResource;
  themes: AdminThemesResource;
  marketplace: AdminMarketplaceResource;
  uploads: AdminUploadsResource;
}

export interface StorefrontApi {
  products: StorefrontProductsResource;
  categories: StorefrontCategoriesResource;
  collections: StorefrontCollectionsResource;
  regions: StorefrontRegionsResource;
  storefront: StorefrontStoreResource;

  carts: StorefrontCartsResource;
  orders: StorefrontOrdersResource;
  customers: StorefrontCustomersResource;

  paymentCollections: StorefrontPaymentCollectionsResource;
  paymentProviders: StorefrontPaymentProvidersResource;
  shippingOptions: StorefrontShippingOptionsResource;
}
