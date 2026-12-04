import type { ProductDTO, ProductVariantDTO } from "../dto/product";
import type {
  CreateProductRequest,
  UpdateProductRequest,
  VariantRequest,
} from "../dto/catalog-inputs";
import type {
  CreatePriceRequest,
  VariantInventoryLinkRequest,
} from "../dto/catalog-requests";
import type { ProductVariantInventoryItemDTO } from "../dto/inventory";
import type { PriceDTO } from "../dto/pricing";
import type { ProductStatus } from "../dto/catalog-status";
import type { DeletedResponse, ListResponse } from "../common/pagination";

export interface ProductListQuery {
  q?: string;
  status?: ProductStatus;
  handle?: string;
  type_id?: string;
  collection_id?: string;
  external_id?: string;
  limit?: number;
  offset?: number;
  order?: string;
  fields?: string;
}

export interface AdminProductVariantPricesResource {
  create(
    productId: string,
    variantId: string,
    input: CreatePriceRequest
  ): Promise<PriceDTO>;
}

export interface AdminProductVariantInventoryItemsResource {
  create(
    productId: string,
    variantId: string,
    input: VariantInventoryLinkRequest
  ): Promise<ProductVariantInventoryItemDTO>;
  delete(
    productId: string,
    variantId: string,
    inventoryItemId: string
  ): Promise<DeletedResponse>;
}

export interface AdminProductVariantsResource {
  create(productId: string, input: VariantRequest): Promise<ProductVariantDTO>;
  update(
    productId: string,
    variantId: string,
    input: VariantRequest
  ): Promise<ProductVariantDTO>;
  delete(productId: string, variantId: string): Promise<DeletedResponse>;
  prices: AdminProductVariantPricesResource;
  inventoryItems: AdminProductVariantInventoryItemsResource;
}

export interface AdminProductsResource {
  list(query?: ProductListQuery): Promise<ListResponse<"products", ProductDTO>>;
  get(id: string): Promise<ProductDTO>;
  create(input: CreateProductRequest): Promise<ProductDTO>;
  update(id: string, input: UpdateProductRequest): Promise<ProductDTO>;
  delete(id: string): Promise<DeletedResponse>;
  variants: AdminProductVariantsResource;
}
