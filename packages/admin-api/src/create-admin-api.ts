import type { AdminApi } from "@edgecart/contract";
import {
  createAdminRequest,
  type AdminApiClientOptions,
} from "./client";
import type { AdminOrdersResourceWithEdits } from "./resources/orders";
import { createCategoriesResource, createCollectionsResource, createPriceListsResource, createPricesResource } from "./resources/catalog";
import { createCustomerGroupsResource, createCustomersResource } from "./resources/customers";
import { createDashboardResource } from "./resources/dashboard";
import { createFulfillmentsResource } from "./resources/fulfillments";
import { createFulfillmentSetsResource, createServiceZonesResource, createShippingOptionsResource, createShippingOptionTypesResource, createShippingProfilesResource } from "./resources/fulfillment-setup";
import { createInventoryItemsResource, createReservationsResource, createStockLocationsResource } from "./resources/inventory";
import { createMerchantRuleSetsResource } from "./resources/merchant-rules";
import { createObservabilityResource } from "./resources/observability";
import { createOrderChangesResource, createOrderClaimsResource, createOrderExchangesResource, createOrderReturnsResource } from "./resources/order-changes";
import { createOrdersResource } from "./resources/orders";
import { createPaymentCollectionsResource } from "./resources/payment-collections";
import { createPaymentsResource } from "./resources/payments";
import { createProductsResource } from "./resources/products";
import { createCampaignsResource, createPromotionsResource } from "./resources/promotions";
import { createApiKeysResource, createCurrenciesResource, createRegionsResource, createSalesChannelsResource, createStoresResource } from "./resources/settings";
import { createTaxRateRulesResource, createTaxRatesResource, createTaxRegionsResource } from "./resources/tax";
import { createTranslationsResource } from "./resources/translations";
import { createWebhookDeliveriesResource, createWebhookEndpointsResource } from "./resources/webhooks";

/**
 * The admin client's orders resource also exposes the edit and manual-payment
 * endpoints that are not yet part of the frozen contract `AdminApi` type.
 */
export type AdminApiWithOrders = Omit<AdminApi, "orders"> & {
  orders: AdminOrdersResourceWithEdits;
};

/**
 * Resource-oriented Admin API client. The low-level `createAdminRequest`
 * remains available as an escape hatch for endpoints that do not have a
 * resource module yet.
 */
export function createAdminApi(
  options: AdminApiClientOptions
): AdminApiWithOrders {
  const request = createAdminRequest(options);
  return {
    products: createProductsResource(request),

    orders: createOrdersResource(request),
    orderReturns: createOrderReturnsResource(request),
    orderClaims: createOrderClaimsResource(request),
    orderExchanges: createOrderExchangesResource(request),
    orderChanges: createOrderChangesResource(request),

    payments: createPaymentsResource(request),
    paymentCollections: createPaymentCollectionsResource(request),
    fulfillments: createFulfillmentsResource(request),
    fulfillmentSets: createFulfillmentSetsResource(request),
    serviceZones: createServiceZonesResource(request),
    shippingProfiles: createShippingProfilesResource(request),
    shippingOptionTypes: createShippingOptionTypesResource(request),
    shippingOptions: createShippingOptionsResource(request),

    categories: createCategoriesResource(request),
    collections: createCollectionsResource(request),
    priceLists: createPriceListsResource(request),
    prices: createPricesResource(request),
    stockLocations: createStockLocationsResource(request),
    inventoryItems: createInventoryItemsResource(request),
    reservations: createReservationsResource(request),

    customers: createCustomersResource(request),
    customerGroups: createCustomerGroupsResource(request),
    campaigns: createCampaignsResource(request),
    promotions: createPromotionsResource(request),
    translations: createTranslationsResource(request),

    stores: createStoresResource(request),
    regions: createRegionsResource(request),
    currencies: createCurrenciesResource(request),
    salesChannels: createSalesChannelsResource(request),
    apiKeys: createApiKeysResource(request),
    taxRegions: createTaxRegionsResource(request),
    taxRates: createTaxRatesResource(request),
    taxRateRules: createTaxRateRulesResource(request),

    dashboard: createDashboardResource(request),
    merchantRules: createMerchantRuleSetsResource(request),
    webhookEndpoints: createWebhookEndpointsResource(request),
    webhookDeliveries: createWebhookDeliveriesResource(request),
    observability: createObservabilityResource(request),
  };
}
