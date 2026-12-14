import type { AdminApiKeysResource, AdminCurrenciesResource, AdminRegionsResource, AdminSalesChannelsResource, AdminStoreLocalesResource, AdminStoresResource, CreateApiKeyRequest, CreateRegionRequest, CreateSalesChannelRequest, CreateStoreLocaleRequest, CreateStoreRequest, DeletedResponse, StoreBootstrapResponse, UpdateRegionRequest, UpdateStoreRequest, SalesChannelEntityResponse, StoreEntityResponse, StoreListResponse, StoreLocaleEntityResponse, StoreLocaleListResponse, RegionListResponse, ApiKeyCreatedEntityResponse, ApiKeyListResponse, CurrencyListResponse, SalesChannelListResponse, RegionEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createStoresResource(request: AdminRequest): AdminStoresResource {
  return {
    async list(query) {
      return await request<StoreListResponse>(
        withQuery("/stores", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },

    async get(id: string) {
      const body = await request<StoreEntityResponse>(
        `/stores/${segment(id)}`
      );
      return body.store;
    },

    async create(input: CreateStoreRequest) {
      const body = await request<StoreEntityResponse>("/stores", {
        method: "POST",
        body: input,
      });
      return body.store;
    },

    async update(id: string, input: UpdateStoreRequest) {
      const body = await request<StoreEntityResponse>(
        `/stores/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.store;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/stores/${segment(id)}`, {
        method: "DELETE",
      });
    },

    async bootstrap() {
      return await request<StoreBootstrapResponse>("/stores/bootstrap", {
        method: "POST",
      });
    },

    locales: createStoreLocalesResource(request),
  };
}

export function createStoreLocalesResource(
  request: AdminRequest
): AdminStoreLocalesResource {
  return {
    async list() {
      return await request<StoreLocaleListResponse>("/store-locales");
    },

    async create(input: CreateStoreLocaleRequest) {
      const body = await request<StoreLocaleEntityResponse>(
        "/store-locales",
        { method: "POST", body: input }
      );
      return body.locale;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(
        `/store-locales/${segment(id)}`,
        { method: "DELETE" }
      );
    },

    async setDefault(id: string) {
      const body = await request<StoreLocaleEntityResponse>(
        `/store-locales/${segment(id)}/default`,
        { method: "POST" }
      );
      return body.locale;
    },
  };
}

export function createCurrenciesResource(
  request: AdminRequest
): AdminCurrenciesResource {
  return {
    async list(query) {
      return await request<CurrencyListResponse>(
        withQuery("/currencies", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },
  };
}

export function createRegionsResource(
  request: AdminRequest
): AdminRegionsResource {
  return {
    async list(query) {
      return await request<RegionListResponse>(
        withQuery("/regions", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },

    async get(id: string) {
      const body = await request<RegionEntityResponse>(
        `/regions/${segment(id)}`
      );
      return body.region;
    },

    async create(input: CreateRegionRequest) {
      const body = await request<RegionEntityResponse>("/regions", {
        method: "POST",
        body: input,
      });
      return body.region;
    },

    async update(id: string, input: UpdateRegionRequest) {
      const body = await request<RegionEntityResponse>(
        `/regions/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.region;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/regions/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}

export function createSalesChannelsResource(
  request: AdminRequest
): AdminSalesChannelsResource {
  return {
    async list(query) {
      return await request<SalesChannelListResponse>(
        withQuery("/sales-channels", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },

    async create(input: CreateSalesChannelRequest) {
      const body = await request<
        SalesChannelEntityResponse
      >("/sales-channels", { method: "POST", body: input });
      return body.salesChannel;
    },
  };
}

export function createApiKeysResource(
  request: AdminRequest
): AdminApiKeysResource {
  return {
    async list(query) {
      return await request<ApiKeyListResponse>(
        withQuery("/api-keys", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },

    async create(input: CreateApiKeyRequest) {
      const body = await request<ApiKeyCreatedEntityResponse>(
        "/api-keys",
        { method: "POST", body: input }
      );
      return body.apiKey;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/api-keys/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
