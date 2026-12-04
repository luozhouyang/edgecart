import type { AdminCategoriesResource, AdminCollectionsResource, AdminPriceListsResource, AdminPricesResource, CreateCategoryRequest, CreateCollectionRequest, CreatePriceListRequest, CreatePriceRequest, DeletedResponse, UpdateCategoryRequest, UpdateCollectionRequest, UpdatePriceListRequest, UpdatePriceRequest, PricesListResponse, CollectionListResponse, PriceEntityResponse, PriceListEntityResponse, CategoryEntityResponse, CollectionEntityResponse, PriceListListResponse, CategoryListResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createCategoriesResource(
  request: AdminRequest
): AdminCategoriesResource {
  return {
    async list(query) {
      return await request<CategoryListResponse>(
        withQuery("/categories", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
          parent_category_id: query?.parent_category_id,
          is_active: query?.is_active,
          is_internal: query?.is_internal,
        })
      );
    },

    async get(id: string) {
      const body = await request<CategoryEntityResponse>(
        `/categories/${segment(id)}`
      );
      return body.category;
    },

    async create(input: CreateCategoryRequest) {
      const body = await request<CategoryEntityResponse>(
        "/categories",
        { method: "POST", body: input }
      );
      return body.category;
    },

    async update(id: string, input: UpdateCategoryRequest) {
      const body = await request<CategoryEntityResponse>(
        `/categories/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.category;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/categories/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}

export function createCollectionsResource(
  request: AdminRequest
): AdminCollectionsResource {
  return {
    async list(query) {
      return await request<
        CollectionListResponse
      >(
        withQuery("/collections", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
          handle: query?.handle,
          external_id: query?.external_id,
        })
      );
    },

    async get(id: string) {
      const body = await request<
        CollectionEntityResponse
      >(`/collections/${segment(id)}`);
      return body.collection;
    },

    async create(input: CreateCollectionRequest) {
      const body = await request<
        CollectionEntityResponse
      >("/collections", { method: "POST", body: input });
      return body.collection;
    },

    async update(id: string, input: UpdateCollectionRequest) {
      const body = await request<
        CollectionEntityResponse
      >(`/collections/${segment(id)}`, { method: "POST", body: input });
      return body.collection;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/collections/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}

export function createPriceListsResource(
  request: AdminRequest
): AdminPriceListsResource {
  return {
    async list(query) {
      return await request<PriceListListResponse>(
        withQuery("/price-lists", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
          status: query?.status,
          type: query?.type,
        })
      );
    },

    async get(id: string) {
      const body = await request<PriceListEntityResponse>(
        `/price-lists/${segment(id)}`
      );
      return body.price_list;
    },

    async create(input: CreatePriceListRequest) {
      const body = await request<PriceListEntityResponse>(
        "/price-lists",
        { method: "POST", body: input }
      );
      return body.price_list;
    },

    async update(id: string, input: UpdatePriceListRequest) {
      const body = await request<PriceListEntityResponse>(
        `/price-lists/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.price_list;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/price-lists/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}

export function createPricesResource(
  request: AdminRequest
): AdminPricesResource {
  return {
    async list(query) {
      return await request<PricesListResponse>(
        withQuery("/prices", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
          price_list_id: query?.price_list_id,
          price_set_id: query?.price_set_id,
          currency_code: query?.currency_code,
        })
      );
    },

    async createForVariant(
      productId: string,
      variantId: string,
      input: CreatePriceRequest
    ) {
      const body = await request<PriceEntityResponse>(
        `/products/${segment(productId)}/variants/${segment(variantId)}/prices`,
        { method: "POST", body: input }
      );
      return body.price;
    },

    async update(id: string, input: UpdatePriceRequest) {
      const body = await request<PriceEntityResponse>(
        `/prices/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.price;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/prices/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
