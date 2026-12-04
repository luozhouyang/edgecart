import type { ShippingOptionDTO } from "../dto/fulfillment";

export interface StorefrontShippingOptionsQuery {
  cart_id?: string;
  country_code?: string;
  currency_code?: string;
  region_id?: string;
}

export interface StorefrontShippingOptionsResource {
  list(query?: StorefrontShippingOptionsQuery): Promise<ShippingOptionDTO[]>;
}
