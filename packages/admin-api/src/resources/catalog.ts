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
          parentCategoryId: query?.parentCategoryId,
          isActive: query?.isActive,
          isInternal: query?.isInternal,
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
          externalId: query?.externalId,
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
      return body.priceList;
    },

    async create(input: CreatePriceListRequest) {
      const body = await request<PriceListEntityResponse>(
        "/price-lists",
        { method: "POST", body: input }
      );
      return body.priceList;
    },

    async update(id: string, input: UpdatePriceListRequest) {
      const body = await request<PriceListEntityResponse>(
        `/price-lists/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.priceList;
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
          priceListId: query?.priceListId,
          priceSetId: query?.priceSetId,
          currencyCode: query?.currencyCode,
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
