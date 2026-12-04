import type { RegionDTO } from "./region";
import type { StoreDTO } from "./store";

/** Key-free `/storefront-config` bootstrap returned to the browser. */
export interface StorefrontConfig {
  store: {
    id: string;
    name: string;
    handle: string;
    description: string | null;
    logo_url: string | null;
  };
  default_region: RegionDTO | null;
  /** Store currency used before any region exists. */
  default_currency_code: string | null;
  /** Locale codes configured for this store; empty disables the switcher. */
  supported_locales: string[];
  /** Publishable storefront key (`pk_...`); public by design. */
  publishable_key: string | null;
}

/** Storefront payment configuration, including the Stripe publishable key. */
export interface StorefrontProviders {
  payment_providers: { id: string }[];
  publishable_key: string | null;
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
  | "logo_url"
  | "default_region_id"
  | "supported_currencies"
  | "supported_locales"
>;

export interface StorefrontDetails {
  store: StorefrontStoreDTO;
  default_region: RegionDTO | null;
}
