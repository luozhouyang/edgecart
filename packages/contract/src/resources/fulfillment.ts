import type { DeletedResponse, ListResponse } from "../common/pagination";
import type {
  FulfillmentSetDTO,
  ServiceZoneDTO,
  ShippingOptionDTO,
  ShippingOptionTypeDTO,
  ShippingProfileDTO,
} from "../dto/fulfillment";
import type {
  CreateFulfillmentSetRequest,
  CreateServiceZoneRequest,
  CreateShippingOptionTypeRequest,
  CreateShippingProfileRequest,
  ShippingOptionRequest,
} from "../dto/fulfillment-inputs";
import type { AdminListQuery } from "./common";

export interface AdminFulfillmentSetsResource {
  list(): Promise<FulfillmentSetDTO[]>;
  create(input: CreateFulfillmentSetRequest): Promise<FulfillmentSetDTO>;
  get(id: string): Promise<FulfillmentSetDTO>;
}

export interface AdminServiceZonesResource {
  list(): Promise<ServiceZoneDTO[]>;
  create(input: CreateServiceZoneRequest): Promise<ServiceZoneDTO>;
  get(id: string): Promise<ServiceZoneDTO>;
}

export interface AdminShippingProfilesResource {
  list(): Promise<ShippingProfileDTO[]>;
  create(input: CreateShippingProfileRequest): Promise<ShippingProfileDTO>;
  get(id: string): Promise<ShippingProfileDTO>;
}

export interface AdminShippingOptionTypesResource {
  list(): Promise<ShippingOptionTypeDTO[]>;
  create(
    input: CreateShippingOptionTypeRequest
  ): Promise<ShippingOptionTypeDTO>;
}

export interface AdminShippingOptionsResource {
  list(
    query?: AdminListQuery
  ): Promise<ListResponse<"shipping_options", ShippingOptionDTO>>;
  create(input: ShippingOptionRequest): Promise<ShippingOptionDTO>;
  get(id: string): Promise<ShippingOptionDTO>;
  update(id: string, input: ShippingOptionRequest): Promise<ShippingOptionDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
