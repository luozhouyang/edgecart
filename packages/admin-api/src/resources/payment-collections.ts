import type { AdminPaymentCollectionsResource, PaymentCollectionListQuery, PaymentCollectionListResponse, PaymentCollectionEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";

function collectionPath(id: string): string {
  return `/payment-collections/${encodeURIComponent(id)}`;
}

function listQuery(query: PaymentCollectionListQuery | undefined): string {
  if (!query) {
    return "";
  }
  const search = new URLSearchParams();
  if (query.status) search.set("status", query.status);
  if (query.order_id) search.set("order_id", query.order_id);
  if (query.cart_id) search.set("cart_id", query.cart_id);
  if (query.limit !== undefined) search.set("limit", String(query.limit));
  if (query.offset !== undefined) search.set("offset", String(query.offset));
  if (query.order) search.set("order", query.order);
  return search.toString();
}

export function createPaymentCollectionsResource(
  request: AdminRequest
): AdminPaymentCollectionsResource {
  return {
    async list(query?: PaymentCollectionListQuery) {
      const search = listQuery(query);
      return await request<
        PaymentCollectionListResponse
      >(search ? `/payment-collections?${search}` : "/payment-collections");
    },

    async get(id: string) {
      const body = await request<
        PaymentCollectionEntityResponse
      >(collectionPath(id));
      return body.payment_collection;
    },
  };
}
