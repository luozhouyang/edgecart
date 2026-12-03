import type { Metadata, MetadataValue } from "./metadata";

/**
 * Domain-shaped JSON carried by columns that store provider or plugin data.
 * Each alias names the aggregate that owns the payload; they share the
 * metadata value model (nested JSON objects and arrays) so a provider can
 * evolve its payload without a migration.
 */
export type ProviderData = Metadata;
export type FulfillmentData = Metadata;
export type ShippingOptionData = Metadata;
export type ShippingMethodData = Metadata;
export type TaxLineData = Metadata;
export type CartAdjustmentData = Metadata;
export type OrderAdjustmentData = Metadata;
export type OrderChangeData = Metadata;
export type WebhookPayload = Metadata;
export type AuditData = Metadata;
export type PluginSettings = Metadata;
export type PluginStorageData = Metadata;
export type PluginEventData = Metadata;

/** Provider webhook `data` envelope; `object` is the provider's entity. */
export interface PaymentWebhookData {
  object: Metadata;
  [key: string]: MetadataValue;
}

/** A service zone geo entry as accepted by the fulfillment API. */
export interface GeoZone {
  type?: string;
  country_code?: string;
  countryCode?: string;
}

/** Snapshot shape stored on cart/order line items. */
export interface VariantOptionValue {
  id: string;
  option_id: string;
  value: string;
}

/**
 * Raw manifest document as stored in `plugin_release.manifest`. The plugin
 * SDK validates it into its richer `PluginManifest`; the database layer keeps
 * the structural shape so `@edgecart/commerce-core` stays independent of the
 * SDK package.
 */
export interface PluginManifestDocument {
  schemaVersion: number;
  id: string;
  name: string;
  version: string;
  description?: string;
  license?: string;
  publisher?: {
    id: string;
    name: string;
    url?: string;
    security?: string;
  };
  engines?: { edgecart?: string };
  runtime: string;
  capabilities: string[];
  allowedHosts?: string[];
  storage?: Record<
    string,
    { indexes?: string[][]; uniqueIndexes?: string[][] }
  >;
  hooks: string[];
  admin?: {
    pages?: { path: string; label: string; icon?: string }[];
    settings?: Metadata[];
    blocks?: Metadata[];
    orderPanel?: Metadata[];
  };
  storefront?: Metadata;
  routes?: Record<string, { permission?: string; public?: boolean }>;
  limits?: { cpuMs?: number; subRequests?: number; wallMs?: number };
  assets?: { entry?: string; basePath?: string };
}
