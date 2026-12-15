import type {
  AddDraftOrderItemRequest,
  AdminMutationOptions,
  AdminOrdersResource,
  ApplyPromotionRequest,
  CartCustomerRequest,
  CreateFulfillmentRequest,
  DeletedResponse,
  DraftOrderConvertRequest,
  DraftOrderCreateRequest,
  DraftOrderDTO,
  DraftOrderListQuery,
  DraftOrderRegionRequest,
  EntityResponse,
  FulfillmentDTO,
  FulfillmentEntityResponse,
  ListResponse,
  OrderChangeDTO,
  OrderDTO,
  OrderEditActionRequest,
  OrderEditConfirmRequest,
  OrderEditDTO,
  OrderEditEntityResponse,
  OrderEntityResponse,
  OrderGetOptions,
  OrderListQuery,
  ManualPaymentResult,
  RecordManualPaymentRequest,
  ShippingMethodRequest,
  UpdateCartRequest,
  UpdateDraftOrderItemRequest,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

/**
 * Backwards-compatible alias: `AdminOrdersResource` now declares drafts and
 * edits itself, but callers importing the old intersection type keep working.
 */
export type AdminOrdersResourceWithDrafts = AdminOrdersResource;

function orderPath(id: string): string {
  return `/orders/${segment(id)}`;
}

function editPath(changeId: string): string {
  return `/order-edits/${segment(changeId)}`;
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

export function createOrdersResource(
  request: AdminRequest
): AdminOrdersResource {
  return {
    async list(query?: OrderListQuery) {
      const search = listQuery(query);
      return await request<ListResponse<"orders", OrderDTO>>(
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

    async recordManualPayment(
      orderId: string,
      input: RecordManualPaymentRequest,
      options?: AdminMutationOptions
    ) {
      return await request<ManualPaymentResult>(
        `${orderPath(orderId)}/payments/manual`,
        {
          method: "POST",
          body: input,
          idempotencyKey: options?.idempotencyKey,
        }
      );
    },

    edits: {
      async create(orderId: string) {
        const body = await request<OrderEditEntityResponse>(
          `${orderPath(orderId)}/edits`,
          { method: "POST" }
        );
        return body.orderEdit;
      },

      async getCurrent(orderId: string) {
        const body = await request<OrderEditEntityResponse>(
          `${orderPath(orderId)}/edits/current`
        );
        return body.orderEdit;
      },

      async cancel(changeId: string) {
        const body = await request<
          EntityResponse<"orderChange", OrderChangeDTO>
        >(`${editPath(changeId)}/cancel`, { method: "POST" });
        return body.orderChange;
      },

      // The edit-action route has no server-side idempotency handling, so no
      // Idempotency-Key is sent. A retried action can therefore stage twice;
      // the UI keeps actions single-flight and refreshes on conflicts.
      async addAction(changeId: string, input: OrderEditActionRequest) {
        const body = await request<OrderEditEntityResponse>(
          `${editPath(changeId)}/actions`,
          { method: "POST", body: input }
        );
        return body.orderEdit;
      },

      async confirm(
        changeId: string,
        input: OrderEditConfirmRequest,
        options?: { idempotencyKey?: string }
      ) {
        const body = await request<OrderEntityResponse>(
          `${editPath(changeId)}/confirm`,
          {
            method: "POST",
            body: input,
            idempotencyKey: options?.idempotencyKey,
          }
        );
        return body.order;
      },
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
      async create(input: DraftOrderCreateRequest) {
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

      async update(id: string, input: UpdateCartRequest) {
        return await request<DraftOrderDTO>(draftPath(id), {
          method: "POST",
          body: input,
        });
      },

      async delete(id: string) {
        return await request<DeletedResponse>(draftPath(id), {
          method: "DELETE",
        });
      },

      async setCustomer(id: string, input: CartCustomerRequest) {
        return await request<DraftOrderDTO>(
          `${draftPath(id)}/customer`,
          { method: "POST", body: input }
        );
      },

      async removeCustomer(id: string) {
        return await request<DraftOrderDTO>(
          `${draftPath(id)}/customer`,
          { method: "DELETE" }
        );
      },

      async setRegion(id: string, input: DraftOrderRegionRequest) {
        return await request<DraftOrderDTO>(`${draftPath(id)}/region`, {
          method: "POST",
          body: input,
        });
      },

      async removeRegion(id: string) {
        return await request<DraftOrderDTO>(
          `${draftPath(id)}/region`,
          { method: "DELETE" }
        );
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

      async addShippingMethod(
        id: string,
        input: ShippingMethodRequest
      ) {
        return await request<DraftOrderDTO>(
          `${draftPath(id)}/shipping-methods`,
          { method: "POST", body: input }
        );
      },

      async removeShippingMethod(id: string, methodId: string) {
        return await request<DraftOrderDTO>(
          `${draftPath(id)}/shipping-methods/${segment(methodId)}`,
          { method: "DELETE" }
        );
      },

      async applyPromotion(id: string, input: ApplyPromotionRequest) {
        return await request<DraftOrderDTO>(
          `${draftPath(id)}/promotions`,
          { method: "POST", body: input }
        );
      },

      async removePromotion(id: string, promotionId: string) {
        return await request<DraftOrderDTO>(
          `${draftPath(id)}/promotions/${segment(promotionId)}`,
          { method: "DELETE" }
        );
      },

      async convert(id: string, input: DraftOrderConvertRequest) {
        const body = await request<OrderEntityResponse>(
          `${draftPath(id)}/convert`,
          { method: "POST", body: input }
        );
        return body.order;
      },
    },
  };
}
