import type { ShippingOptionDTO } from "../dto/fulfillment";

export interface StorefrontShippingOptionsQuery {
  cartId?: string;
  countryCode?: string;
  currencyCode?: string;
  regionId?: string;
}

export interface StorefrontShippingOptionsResource {
  list(query?: StorefrontShippingOptionsQuery): Promise<ShippingOptionDTO[]>;
}
