import type { AdminFulfillmentSetsResource, AdminServiceZonesResource, AdminShippingOptionsResource, AdminShippingOptionTypesResource, AdminShippingProfilesResource, CreateFulfillmentSetRequest, CreateServiceZoneRequest, CreateShippingOptionTypeRequest, CreateShippingProfileRequest, DeletedResponse, FulfillmentSetDTO, ServiceZoneDTO, ShippingOptionRequest, ShippingOptionTypeDTO, ShippingProfileDTO, ShippingProfileEntityResponse, ServiceZoneEntityResponse, FulfillmentSetEntityResponse, ShippingOptionEntityResponse, ShippingOptionTypeEntityResponse, ShippingOptionListResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createFulfillmentSetsResource(
  request: AdminRequest
): AdminFulfillmentSetsResource {
  return {
    async list() {
      const body = await request<{ fulfillment_sets: FulfillmentSetDTO[] }>(
        "/fulfillment-sets"
      );
      return body.fulfillment_sets;
    },

    async create(input: CreateFulfillmentSetRequest) {
      const body = await request<
        FulfillmentSetEntityResponse
      >("/fulfillment-sets", { method: "POST", body: input });
      return body.fulfillment_set;
    },

    async get(id: string) {
      const body = await request<
        FulfillmentSetEntityResponse
      >(`/fulfillment-sets/${segment(id)}`);
      return body.fulfillment_set;
    },
  };
}

export function createServiceZonesResource(
  request: AdminRequest
): AdminServiceZonesResource {
  return {
    async list() {
      const body = await request<{ service_zones: ServiceZoneDTO[] }>(
        "/service-zones"
      );
      return body.service_zones;
    },

    async create(input: CreateServiceZoneRequest) {
      const body = await request<ServiceZoneEntityResponse>(
        "/service-zones",
        { method: "POST", body: input }
      );
      return body.service_zone;
    },

    async get(id: string) {
      const body = await request<ServiceZoneEntityResponse>(
        `/service-zones/${segment(id)}`
      );
      return body.service_zone;
    },
  };
}

export function createShippingProfilesResource(
  request: AdminRequest
): AdminShippingProfilesResource {
  return {
    async list() {
      const body = await request<{ shipping_profiles: ShippingProfileDTO[] }>(
        "/shipping-profiles"
      );
      return body.shipping_profiles;
    },

    async create(input: CreateShippingProfileRequest) {
      const body = await request<
        ShippingProfileEntityResponse
      >("/shipping-profiles", { method: "POST", body: input });
      return body.shipping_profile;
    },

    async get(id: string) {
      const body = await request<
        ShippingProfileEntityResponse
      >(`/shipping-profiles/${segment(id)}`);
      return body.shipping_profile;
    },
  };
}

export function createShippingOptionTypesResource(
  request: AdminRequest
): AdminShippingOptionTypesResource {
  return {
    async list() {
      const body = await request<{
        shipping_option_types: ShippingOptionTypeDTO[];
      }>("/shipping-option-types");
      return body.shipping_option_types;
    },

    async create(input: CreateShippingOptionTypeRequest) {
      const body = await request<
        ShippingOptionTypeEntityResponse
      >("/shipping-option-types", { method: "POST", body: input });
      return body.shipping_option_type;
    },
  };
}

export function createShippingOptionsResource(
  request: AdminRequest
): AdminShippingOptionsResource {
  return {
    async list(query) {
      return await request<ShippingOptionListResponse>(
        withQuery("/shipping-options", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },

    async create(input: ShippingOptionRequest) {
      const body = await request<
        ShippingOptionEntityResponse
      >("/shipping-options", { method: "POST", body: input });
      return body.shipping_option;
    },

    async get(id: string) {
      const body = await request<
        ShippingOptionEntityResponse
      >(`/shipping-options/${segment(id)}`);
      return body.shipping_option;
    },

    async update(id: string, input: ShippingOptionRequest) {
      const body = await request<
        ShippingOptionEntityResponse
      >(`/shipping-options/${segment(id)}`, { method: "POST", body: input });
      return body.shipping_option;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/shipping-options/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
