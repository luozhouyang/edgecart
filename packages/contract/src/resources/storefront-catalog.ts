import type {
  CategoryListResponse,
  CollectionListResponse,
  ProductListResponse,
  RegionListResponse,
} from "../responses";
import type { ProductDTO } from "../dto/product";
import type { StorefrontDetails } from "../dto/storefront";
import type { StorefrontListQuery } from "./storefront-common";

export interface StorefrontProductListQuery {
  q?: string;
  handle?: string;
  type_id?: string;
  collection_id?: string;
  category_id?: string;
  region_id?: string;
  currency_code?: string;
  quantity?: number;
  limit?: number;
  offset?: number;
  order?: string;
}

export interface StorefrontProductGetQuery {
  region_id?: string;
  currency_code?: string;
  quantity?: number;
}

export interface StorefrontProductsResource {
  list(query?: StorefrontProductListQuery): Promise<ProductListResponse>;
  get(id: string, query?: StorefrontProductGetQuery): Promise<ProductDTO>;
}

export interface StorefrontCategoriesResource {
  list(query?: StorefrontListQuery): Promise<CategoryListResponse>;
}

export interface StorefrontCollectionsResource {
  list(query?: StorefrontListQuery): Promise<CollectionListResponse>;
}

export interface StorefrontRegionsResource {
  list(query?: StorefrontListQuery): Promise<RegionListResponse>;
}

/** Authenticated store profile used after the key-free config bootstrap. */
export interface StorefrontStoreResource {
  get(): Promise<StorefrontDetails>;
}
