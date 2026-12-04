import type { AdminFulfillmentSetsResource, AdminServiceZonesResource, AdminShippingOptionsResource, AdminShippingOptionTypesResource, AdminShippingProfilesResource, CreateFulfillmentSetRequest, CreateServiceZoneRequest, CreateShippingOptionTypeRequest, CreateShippingProfileRequest, DeletedResponse, FulfillmentSetDTO, ServiceZoneDTO, ShippingOptionRequest, ShippingOptionTypeDTO, ShippingProfileDTO, ShippingProfileEntityResponse, ServiceZoneEntityResponse, FulfillmentSetEntityResponse, ShippingOptionEntityResponse, ShippingOptionTypeEntityResponse, ShippingOptionListResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createFulfillmentSetsResource(
  request: AdminRequest
): AdminFulfillmentSetsResource {
  return {
    async list() {
      const body = await request<{ fulfillmentSets: FulfillmentSetDTO[] }>(
        "/fulfillment-sets"
      );
      return body.fulfillmentSets;
    },

    async create(input: CreateFulfillmentSetRequest) {
      const body = await request<
        FulfillmentSetEntityResponse
      >("/fulfillment-sets", { method: "POST", body: input });
      return body.fulfillmentSet;
    },

    async get(id: string) {
      const body = await request<
        FulfillmentSetEntityResponse
      >(`/fulfillment-sets/${segment(id)}`);
      return body.fulfillmentSet;
    },
  };
}

export function createServiceZonesResource(
  request: AdminRequest
): AdminServiceZonesResource {
  return {
    async list() {
      const body = await request<{ serviceZones: ServiceZoneDTO[] }>(
        "/service-zones"
      );
      return body.serviceZones;
    },

    async create(input: CreateServiceZoneRequest) {
      const body = await request<ServiceZoneEntityResponse>(
        "/service-zones",
        { method: "POST", body: input }
      );
      return body.serviceZone;
    },

    async get(id: string) {
      const body = await request<ServiceZoneEntityResponse>(
        `/service-zones/${segment(id)}`
      );
      return body.serviceZone;
    },
  };
}

export function createShippingProfilesResource(
  request: AdminRequest
): AdminShippingProfilesResource {
  return {
    async list() {
      const body = await request<{ shippingProfiles: ShippingProfileDTO[] }>(
        "/shipping-profiles"
      );
      return body.shippingProfiles;
    },

    async create(input: CreateShippingProfileRequest) {
      const body = await request<
        ShippingProfileEntityResponse
      >("/shipping-profiles", { method: "POST", body: input });
      return body.shippingProfile;
    },

    async get(id: string) {
      const body = await request<
        ShippingProfileEntityResponse
      >(`/shipping-profiles/${segment(id)}`);
      return body.shippingProfile;
    },
  };
}

export function createShippingOptionTypesResource(
  request: AdminRequest
): AdminShippingOptionTypesResource {
  return {
    async list() {
      const body = await request<{
        shippingOptionTypes: ShippingOptionTypeDTO[];
      }>("/shipping-option-types");
      return body.shippingOptionTypes;
    },

    async create(input: CreateShippingOptionTypeRequest) {
      const body = await request<
        ShippingOptionTypeEntityResponse
      >("/shipping-option-types", { method: "POST", body: input });
      return body.shippingOptionType;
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
      return body.shippingOption;
    },

    async get(id: string) {
      const body = await request<
        ShippingOptionEntityResponse
      >(`/shipping-options/${segment(id)}`);
      return body.shippingOption;
    },

    async update(id: string, input: ShippingOptionRequest) {
      const body = await request<
        ShippingOptionEntityResponse
      >(`/shipping-options/${segment(id)}`, { method: "POST", body: input });
      return body.shippingOption;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/shipping-options/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
