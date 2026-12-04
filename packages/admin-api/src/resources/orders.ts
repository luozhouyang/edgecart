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
  if (query.paymentStatus) search.set("paymentStatus", query.paymentStatus);
  if (query.fulfillmentStatus) {
    search.set("fulfillmentStatus", query.fulfillmentStatus);
  }
  if (query.customerId) search.set("customerId", query.customerId);
  if (query.email) search.set("email", query.email);
  if (query.displayId !== undefined) {
    search.set("displayId", String(query.displayId));
  }
  if (query.withDeleted) search.set("withDeleted", "true");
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
      const search = options?.withDeleted ? "?withDeleted=true" : "";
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
