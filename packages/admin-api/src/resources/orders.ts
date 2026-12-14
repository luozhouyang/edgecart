import type {
  AdminOrdersResource,
  CartDTO,
  CreateFulfillmentRequest,
  DeletedResponse,
  EntityResponse,
  FulfillmentDTO,
  ListResponse,
  OrderGetOptions,
  OrderListQuery,
  OrderEntityResponse,
  FulfillmentEntityResponse,
  OrderListResponse,
  OrderDTO,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

function orderPath(id: string): string {
  return `/orders/${segment(id)}`;
}

function draftPath(id?: string): string {
  return id === undefined
    ? "/orders/drafts"
    : `/orders/drafts/${segment(id)}`;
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

/** A draft order together with the hidden cart that holds its contents. */
export interface DraftOrderDTO {
  order: OrderDTO;
  cart: CartDTO;
}

/** Body of `POST /orders/drafts`. */
export interface CreateDraftOrderRequest {
  regionId?: string;
  customerId?: string;
  salesChannelId?: string;
  currencyCode?: string;
  locale?: string;
  email?: string;
}

/**
 * Draft list query. Drafts are always filtered to `status=draft`; pagination
 * and sorting match the order list.
 */
export interface DraftOrderListQuery {
  q?: string;
  limit?: number;
  offset?: number;
  order?: string;
  fields?: string;
}

export interface AddDraftOrderItemRequest {
  variantId: string;
  quantity: number;
}

export interface UpdateDraftOrderItemRequest {
  quantity: number;
}

export interface AdminOrderDraftsResource {
  create(input: CreateDraftOrderRequest): Promise<DraftOrderDTO>;
  list(
    query?: DraftOrderListQuery
  ): Promise<ListResponse<"orders", OrderDTO>>;
  get(id: string): Promise<DraftOrderDTO>;
  delete(id: string): Promise<DeletedResponse>;
  addItem(
    id: string,
    input: AddDraftOrderItemRequest
  ): Promise<DraftOrderDTO>;
  updateItem(
    id: string,
    lineId: string,
    input: UpdateDraftOrderItemRequest
  ): Promise<DraftOrderDTO>;
  removeItem(id: string, lineId: string): Promise<DeletedResponse>;
}

export type AdminOrdersResourceWithDrafts = AdminOrdersResource & {
  drafts: AdminOrderDraftsResource;
};

export function createOrdersResource(
  request: AdminRequest
): AdminOrdersResourceWithDrafts {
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

    drafts: {
      async create(input: CreateDraftOrderRequest) {
        return await request<DraftOrderDTO>(draftPath(), {
          method: "POST",
          body: input,
        });
      },

      async list(query?: DraftOrderListQuery) {
        return await request<ListResponse<"orders", OrderDTO>>(
          withQuery(draftPath(), {
            q: query?.q,
            limit: query?.limit,
            offset: query?.offset,
            order: query?.order,
            fields: query?.fields,
          })
        );
      },

      async get(id: string) {
        return await request<DraftOrderDTO>(draftPath(id));
      },

      async delete(id: string) {
        return await request<DeletedResponse>(draftPath(id), {
          method: "DELETE",
        });
      },

      async addItem(id: string, input: AddDraftOrderItemRequest) {
        return await request<DraftOrderDTO>(`${draftPath(id)}/items`, {
          method: "POST",
          body: input,
        });
      },

      async updateItem(
        id: string,
        lineId: string,
        input: UpdateDraftOrderItemRequest
      ) {
        return await request<DraftOrderDTO>(
          `${draftPath(id)}/items/${segment(lineId)}`,
          { method: "POST", body: input }
        );
      },

      async removeItem(id: string, lineId: string) {
        return await request<DeletedResponse>(
          `${draftPath(id)}/items/${segment(lineId)}`,
          { method: "DELETE" }
        );
      },
    },
  };
}
