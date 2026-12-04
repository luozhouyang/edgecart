import type { RegionDTO } from "./region";
import type { StoreDTO } from "./store";

/** Key-free `/storefront-config` bootstrap returned to the browser. */
export interface StorefrontConfig {
  store: {
    id: string;
    name: string;
    handle: string;
    description: string | null;
    logoUrl: string | null;
  };
  defaultRegion: RegionDTO | null;
  /** Store currency used before any region exists. */
  defaultCurrencyCode: string | null;
  /** Locale codes configured for this store; empty disables the switcher. */
  supportedLocales: string[];
  /** Publishable storefront key (`pk_...`); public by design. */
  publishableKey: string | null;
}

/** Storefront payment configuration, including the Stripe publishable key. */
export interface StorefrontProviders {
  paymentProviders: { id: string }[];
  publishableKey: string | null;
}

/**
 * Store profile returned by the authenticated store bootstrap. Only the
 * public-facing subset of `StoreDTO` is exposed.
 */
export type StorefrontStoreDTO = Pick<
  StoreDTO,
  | "id"
  | "name"
  | "handle"
  | "description"
  | "logoUrl"
  | "defaultRegionId"
  | "supportedCurrencies"
  | "supportedLocales"
>;

export interface StorefrontDetails {
  store: StorefrontStoreDTO;
  defaultRegion: RegionDTO | null;
}
