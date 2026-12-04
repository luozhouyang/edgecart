import type {
  CategoryListResponse,
  CollectionListResponse,
  ProductEntityResponse,
  ProductListResponse,
  RegionListResponse,
  StorefrontCategoriesResource,
  StorefrontCollectionsResource,
  StorefrontDetails,
  StorefrontProductGetQuery,
  StorefrontProductListQuery,
  StorefrontProductsResource,
  StorefrontRegionsResource,
  StorefrontStoreResource,
} from "@edgecart/contract";
import type { StorefrontRequest } from "../client";
import { segment, withQuery } from "./_query";

function productPath(id: string): string {
  return `/store/products/${segment(id)}`;
}

export function createStorefrontProductsResource(
  request: StorefrontRequest
): StorefrontProductsResource {
  return {
    async list(query?: StorefrontProductListQuery) {
      return await request<ProductListResponse>(
        withQuery("/store/products", {
          q: query?.q,
          handle: query?.handle,
          typeId: query?.typeId,
          collectionId: query?.collectionId,
          categoryId: query?.categoryId,
          regionId: query?.regionId,
          currencyCode: query?.currencyCode,
          quantity: query?.quantity,
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
        })
      );
    },

    async get(id: string, query?: StorefrontProductGetQuery) {
      const body = await request<ProductEntityResponse>(
        withQuery(productPath(id), {
          regionId: query?.regionId,
          currencyCode: query?.currencyCode,
          quantity: query?.quantity,
        })
      );
      return body.product;
    },
  };
}

export function createStorefrontCategoriesResource(
  request: StorefrontRequest
): StorefrontCategoriesResource {
  return {
    async list(query) {
      return await request<CategoryListResponse>(
        withQuery("/store/categories", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
        })
      );
    },
  };
}

export function createStorefrontCollectionsResource(
  request: StorefrontRequest
): StorefrontCollectionsResource {
  return {
    async list(query) {
      return await request<CollectionListResponse>(
        withQuery("/store/collections", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
        })
      );
    },
  };
}

export function createStorefrontRegionsResource(
  request: StorefrontRequest
): StorefrontRegionsResource {
  return {
    async list(query) {
      return await request<RegionListResponse>(
        withQuery("/store/regions", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
        })
      );
    },
  };
}

export function createStorefrontStoreResource(
  request: StorefrontRequest
): StorefrontStoreResource {
  return {
    async get() {
      return await request<StorefrontDetails>("/store/storefront");
    },
  };
}
