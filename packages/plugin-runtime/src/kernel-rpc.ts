import type { PluginInstallationDTO, PluginReleaseDTO, PluginSettings } from "@edgecart/contract";
import type { PluginHook, PluginManifest } from "@edgecart/plugin-sdk";

/**
 * Wire contract between the app/outbox workers and the plugin kernel.
 *
 * These are deliberately concrete shapes. Cloudflare's generated
 * `Service<Entrypoint>` types recursively map every method parameter and
 * return type; the plugin SDK's open-ended JSON types (`PluginHookPayload`,
 * `PluginHookResultValue`) never terminate under that mapping and fail with
 * TS2589. The only plugin-defined JSON that crosses the boundary is carried as
 * a JSON string: the storefront action value, admin console responses, and
 * async event payloads.
 */

/**
 * Settings as they cross the RPC boundary. The settings schema stores scalar
 * values only; the open-ended PluginSettings type stays internal so the
 * sandbox host views can still carry merchant JSON metadata.
 */
export type PluginSettingsRpc = Record<string, string | number | boolean | null>;

/** Installation DTO with concrete settings values. */
export interface PluginInstallationRpc
  extends Omit<PluginInstallationDTO, "settings"> {
  settings: PluginSettingsRpc;
}

/** Release DTO with the parsed manifest rather than the stored document. */
export interface PluginReleaseRpc extends Omit<PluginReleaseDTO, "manifest"> {
  manifest: PluginManifest;
}

/** Publisher identity carried in a marketplace release. */
export interface MarketplacePublisherRpc {
  id: string;
  namespace: string;
  name: string;
  keyId: string;
  publicKey: string;
  keyFingerprint: string;
}

/**
 * Input for importing a marketplace release. The manifest and attestation
 * payload cross the RPC boundary as JSON strings so Cloudflare's generated
 * service types never recurse through open-ended JSON.
 */
export interface ImportMarketplaceReleaseRpcInput {
  marketplaceOrigin: string;
  /** Store whose revocation receipts must be applied to the imported row. */
  storeId?: string;
  remoteReleaseId: string;
  listingId: string;
  manifestJson: string;
  bundleBase64: string;
  expectedManifestHash: string;
  expectedTrustHash: string;
  expectedBundleHash: string;
  expectedBundleSize: number;
  publisher: MarketplacePublisherRpc;
  publisherSignature: string;
  attestation: {
    kid: string;
    payloadJson: string;
    signature: string;
  };
  actorId?: string;
}

export interface ApplyMarketplaceRevocationRpcInput {
  marketplaceOrigin: string;
  /** Feed epoch; ordering is lexicographic on (epoch, seq). */
  epoch: number;
  seq: number;
  remoteReleaseId: string;
  pluginId: string;
  version: string;
  action:
    | "yank"
    | "reinstate"
    | "takedown"
    | "publisher_suspend"
    | "publisher_reinstate";
  reasonCode?: string;
  reason?: string;
  effectiveAt?: string;
  actorId?: string;
}

export interface PluginHookContextInput {
  requestId: string;
  locale?: string;
  currency?: string;
  actor?: { type: "admin" | "customer" | "system"; id?: string };
}

export type CartHookLineItem = {
  id: string;
  product_id: string | null;
  variant_id: string | null;
  quantity: number;
  unit_price: number;
  subtotal: number;
  total: number;
  is_discountable: boolean;
};

export type CartHookShippingMethod = {
  id: string;
  shipping_option_id: string | null;
  amount: number;
};

/** Data passed to `cart:calculate` and `checkout:validate`. */
export type CartHookPayload = {
  cart_id: string;
  customer_id: string | null;
  currency_code: string;
  items: CartHookLineItem[];
  shipping_methods: CartHookShippingMethod[];
  subtotal: number;
  total: number;
};

export interface CartHookInvocationInput {
  storeId: string;
  payload: CartHookPayload;
  context: PluginHookContextInput;
}

/** Data passed to `storefront:action`; values are already host-validated. */
export type StorefrontActionPayload = {
  form_id: string;
  values: PluginSettings;
};

export interface StorefrontActionInvocationInput {
  storeId: string;
  installId: string;
  payload: StorefrontActionPayload;
  context: PluginHookContextInput;
}

export type StorefrontActionRpcResult =
  | { status: "unavailable" }
  | { status: "failed" }
  | { status: "ok"; valueJson: string | null };

export interface AdminInteractionRpcInput {
  storeId: string;
  installId: string;
  actorId: string;
  requestId: string;
  /** Parsed interaction; the plugin-defined action value stays JSON. */
  interactionJson: string;
}

export interface ActionHookInvocationInput {
  storeId: string;
  installId: string;
  hook: PluginHook;
  eventId: string;
  requestId: string;
  /** The event payload is event-type-defined JSON. */
  payloadJson: string;
}

export type ActionHookRpcResult =
  | { status: "ok" }
  | { status: "inactive" }
  | { status: "failed"; error: string };
