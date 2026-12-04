import type { AdminOrdersResource, CreateFulfillmentRequest, DeletedResponse, EntityResponse, FulfillmentDTO, OrderGetOptions, OrderListQuery, OrderEntityResponse, FulfillmentEntityResponse, OrderListResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";

function orderPath(id: string): string {
  return `/orders/${encodeURIComponent(id)}`;
}

function listQuery(query: OrderListQuery | undefined): string {
  if (!query) {
    return "";
  }
  const search = new URLSearchParams();
  if (query.q) search.set("q", query.q);
  if (query.status) search.set("status", query.status);
  if (query.payment_status) search.set("payment_status", query.payment_status);
  if (query.fulfillment_status) {
    search.set("fulfillment_status", query.fulfillment_status);
  }
  if (query.customer_id) search.set("customer_id", query.customer_id);
  if (query.email) search.set("email", query.email);
  if (query.display_id !== undefined) {
    search.set("display_id", String(query.display_id));
  }
  if (query.with_deleted) search.set("with_deleted", "true");
  if (query.limit !== undefined) search.set("limit", String(query.limit));
  if (query.offset !== undefined) search.set("offset", String(query.offset));
  if (query.order) search.set("order", query.order);
  if (query.fields) search.set("fields", query.fields);
  return search.toString();
}

export function createOrdersResource(request: AdminRequest): AdminOrdersResource {
  return {
    async list(query?: OrderListQuery) {
      const search = listQuery(query);
      return await request<OrderListResponse>(
        search ? `/orders?${search}` : "/orders"
      );
    },

    async get(id: string, options?: OrderGetOptions) {
      const search = options?.with_deleted ? "?with_deleted=true" : "";
      const body = await request<OrderEntityResponse>(
        `${orderPath(id)}${search}`
      );
      return body.order;
    },

    async cancel(id: string) {
      const body = await request<OrderEntityResponse>(
        `${orderPath(id)}/cancel`,
        { method: "POST" }
      );
      return body.order;
    },

    async archive(id: string) {
      const body = await request<OrderEntityResponse>(
        `${orderPath(id)}/archive`,
        { method: "POST" }
      );
      return body.order;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(orderPath(id), {
        method: "DELETE",
      });
    },

    fulfillments: {
      async list(orderId: string) {
        const body = await request<
          EntityResponse<"fulfillments", FulfillmentDTO[]>
        >(`${orderPath(orderId)}/fulfillments`);
        return body.fulfillments;
      },

      async create(orderId: string, input: CreateFulfillmentRequest) {
        const body = await request<FulfillmentEntityResponse>(
          `${orderPath(orderId)}/fulfillments`,
          { method: "POST", body: input }
        );
        return body.fulfillment;
      },
    },
  };
}
