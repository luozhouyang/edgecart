import type { FulfillmentDTO } from "../dto/fulfillment";
import type { CreateFulfillmentRequest } from "../dto/fulfillment-inputs";
import type { OrderDTO } from "../dto/order";
import type { OrderStatus } from "../dto/order-status";
import type { DeletedResponse, ListResponse } from "../common/pagination";

export interface OrderListQuery {
  q?: string;
  status?: OrderStatus;
  payment_status?: string;
  fulfillment_status?: string;
  customer_id?: string;
  email?: string;
  display_id?: number;
  with_deleted?: boolean;
  limit?: number;
  offset?: number;
  order?: string;
  fields?: string;
}

export interface OrderGetOptions {
  with_deleted?: boolean;
}

export interface AdminOrderFulfillmentsResource {
  list(orderId: string): Promise<FulfillmentDTO[]>;
  create(
    orderId: string,
    input: CreateFulfillmentRequest
  ): Promise<FulfillmentDTO>;
}

export interface AdminOrdersResource {
  list(query?: OrderListQuery): Promise<ListResponse<"orders", OrderDTO>>;
  get(id: string, options?: OrderGetOptions): Promise<OrderDTO>;
  cancel(id: string): Promise<OrderDTO>;
  archive(id: string): Promise<OrderDTO>;
  delete(id: string): Promise<DeletedResponse>;
  fulfillments: AdminOrderFulfillmentsResource;
}
