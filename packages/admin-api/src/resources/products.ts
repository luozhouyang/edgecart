import type { AdminProductsResource, CreatePriceRequest, CreateProductRequest, DeletedResponse, ProductListQuery, UpdateProductRequest, VariantInventoryLinkRequest, VariantRequest, ProductListResponse, ProductEntityResponse, ProductVariantEntityResponse, PriceEntityResponse, InventoryItemLinkEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment } from "./_query";

function productPath(id: string): string {
  return `/products/${segment(id)}`;
}

function variantPath(productId: string, variantId: string): string {
  return `${productPath(productId)}/variants/${segment(variantId)}`;
}

function listQuery(query: ProductListQuery | undefined): string {
  if (!query) {
    return "";
  }
  const search = new URLSearchParams();
  if (query.q) search.set("q", query.q);
  if (query.status) search.set("status", query.status);
  if (query.handle) search.set("handle", query.handle);
  if (query.type_id) search.set("type_id", query.type_id);
  if (query.collection_id) search.set("collection_id", query.collection_id);
  if (query.external_id) search.set("external_id", query.external_id);
  if (query.limit !== undefined) search.set("limit", String(query.limit));
  if (query.offset !== undefined) search.set("offset", String(query.offset));
  if (query.order) search.set("order", query.order);
  if (query.fields) search.set("fields", query.fields);
  return search.toString();
}

export function createProductsResource(
  request: AdminRequest
): AdminProductsResource {
  return {
    async list(query?: ProductListQuery) {
      const search = listQuery(query);
      return await request<ProductListResponse>(
        search ? `/products?${search}` : "/products"
      );
    },

    async get(id: string) {
      const body = await request<ProductEntityResponse>(
        productPath(id)
      );
      return body.product;
    },

    async create(input: CreateProductRequest) {
      const body = await request<ProductEntityResponse>(
        "/products",
        { method: "POST", body: input }
      );
      return body.product;
    },

    async update(id: string, input: UpdateProductRequest) {
      const body = await request<ProductEntityResponse>(
        productPath(id),
        { method: "POST", body: input }
      );
      return body.product;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(productPath(id), {
        method: "DELETE",
      });
    },

    variants: {
      async create(productId: string, input: VariantRequest) {
        const body = await request<ProductVariantEntityResponse>(
          `${productPath(productId)}/variants`,
          { method: "POST", body: input }
        );
        return body.variant;
      },

      async update(
        productId: string,
        variantId: string,
        input: VariantRequest
      ) {
        const body = await request<ProductVariantEntityResponse>(
          variantPath(productId, variantId),
          { method: "POST", body: input }
        );
        return body.variant;
      },

      async delete(productId: string, variantId: string) {
        return await request<DeletedResponse>(
          variantPath(productId, variantId),
          { method: "DELETE" }
        );
      },

      prices: {
        async create(
          productId: string,
          variantId: string,
          input: CreatePriceRequest
        ) {
          const body = await request<PriceEntityResponse>(
            `${variantPath(productId, variantId)}/prices`,
            { method: "POST", body: input }
          );
          return body.price;
        },
      },

      inventoryItems: {
        async create(
          productId: string,
          variantId: string,
          input: VariantInventoryLinkRequest
        ) {
          const body = await request<
            InventoryItemLinkEntityResponse
          >(`${variantPath(productId, variantId)}/inventory-items`, {
            method: "POST",
            body: input,
          });
          return body.inventory_item_link;
        },

        async delete(
          productId: string,
          variantId: string,
          inventoryItemId: string
        ) {
          return await request<DeletedResponse>(
            `${variantPath(productId, variantId)}/inventory-items/${segment(
              inventoryItemId
            )}`,
            { method: "DELETE" }
          );
        },
      },
    },
  };
}
