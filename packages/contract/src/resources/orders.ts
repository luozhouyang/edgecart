import type { FulfillmentDTO } from "../dto/fulfillment";
import type { CreateFulfillmentRequest } from "../dto/fulfillment-inputs";
import type {
  ApplyPromotionRequest,
  CartCustomerRequest,
  ShippingMethodRequest,
  UpdateCartRequest,
} from "../dto/cart-inputs";
import type { CartDTO } from "../dto/cart";
import type {
  DraftOrderConvertRequest,
  OrderDTO,
  OrderEditActionRequest,
  OrderEditDTO,
} from "../dto/order";
import type { OrderChangeDTO } from "../dto/order-change";
import type { OrderStatus } from "../dto/order-status";
import type { CaptureDTO, PaymentDTO } from "../dto/payment";
import type { DeletedResponse, ListResponse } from "../common/pagination";
import type { AdminMutationOptions } from "./payments";

export interface OrderListQuery {
  q?: string;
  status?: OrderStatus;
  paymentStatus?: string;
  fulfillmentStatus?: string;
  customerId?: string;
  email?: string;
  displayId?: number;
  withDeleted?: boolean;
  limit?: number;
  offset?: number;
  order?: string;
  fields?: string;
}

export interface OrderGetOptions {
  withDeleted?: boolean;
}

export interface AdminOrderFulfillmentsResource {
  list(orderId: string): Promise<FulfillmentDTO[]>;
  create(
    orderId: string,
    input: CreateFulfillmentRequest
  ): Promise<FulfillmentDTO>;
}

/** A draft order together with the hidden cart that holds its contents. */
export interface DraftOrderDTO {
  order: OrderDTO;
  cart: CartDTO;
}

/** Body of `POST /orders/drafts`. */
export interface DraftOrderCreateRequest {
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

/** Body of `POST /orders/drafts/:id/region`. */
export interface DraftOrderRegionRequest {
  regionId: string | null;
}

export interface AdminOrderDraftsResource {
  create(input: DraftOrderCreateRequest): Promise<DraftOrderDTO>;
  list(
    query?: DraftOrderListQuery
  ): Promise<ListResponse<"orders", OrderDTO>>;
  get(id: string): Promise<DraftOrderDTO>;
  /** Address, email, locale and metadata edits through the cart service. */
  update(id: string, input: UpdateCartRequest): Promise<DraftOrderDTO>;
  delete(id: string): Promise<DeletedResponse>;
  setCustomer(
    id: string,
    input: CartCustomerRequest
  ): Promise<DraftOrderDTO>;
  removeCustomer(id: string): Promise<DraftOrderDTO>;
  setRegion(
    id: string,
    input: DraftOrderRegionRequest
  ): Promise<DraftOrderDTO>;
  removeRegion(id: string): Promise<DraftOrderDTO>;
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
  addShippingMethod(
    id: string,
    input: ShippingMethodRequest
  ): Promise<DraftOrderDTO>;
  removeShippingMethod(id: string, methodId: string): Promise<DraftOrderDTO>;
  applyPromotion(
    id: string,
    input: ApplyPromotionRequest
  ): Promise<DraftOrderDTO>;
  removePromotion(id: string, promotionId: string): Promise<DraftOrderDTO>;
  convert(
    id: string,
    input: DraftOrderConvertRequest
  ): Promise<OrderDTO>;
}

/** Result of `POST /orders/:id/payments/manual`. */
export interface ManualPaymentResult {
  payment: PaymentDTO;
  capture: CaptureDTO;
}

/** Body of `POST /orders/:id/payments/manual`. */
export interface RecordManualPaymentRequest {
  amount: number;
}

/** Body of `POST /order-edits/:id/confirm`. */
export interface OrderEditConfirmRequest {
  expectedVersion: number;
  /** Cart snapshot the admin acted on; stale snapshots conflict. */
  expectedCartUpdatedAt?: string;
  /** Required when changing addresses after a fulfillment shipped. */
  acknowledgeShippedAddressChange?: boolean;
  /** Stable key used to replay a retried confirm response. */
  idempotencyKey?: string;
}

/**
 * Staged order editing. The API seeds a hidden working cart from the current
 * order version; every action mutates that cart and only Confirm writes a new
 * order version. The order is untouched until then.
 */
export interface AdminOrderEditsResource {
  create(orderId: string): Promise<OrderEditDTO>;
  getCurrent(orderId: string): Promise<OrderEditDTO>;
  cancel(changeId: string): Promise<OrderChangeDTO>;
  addAction(
    changeId: string,
    input: OrderEditActionRequest
  ): Promise<OrderEditDTO>;
  confirm(
    changeId: string,
    input: OrderEditConfirmRequest,
    options?: AdminMutationOptions
  ): Promise<OrderDTO>;
}

export interface AdminOrdersResource {
  list(query?: OrderListQuery): Promise<ListResponse<"orders", OrderDTO>>;
  get(id: string, options?: OrderGetOptions): Promise<OrderDTO>;
  cancel(id: string): Promise<OrderDTO>;
  archive(id: string): Promise<OrderDTO>;
  delete(id: string): Promise<DeletedResponse>;
  /** Staged editing; Confirm writes a new order version. */
  edits: AdminOrderEditsResource;
  /** Records an offline payment against the order's collection. */
  recordManualPayment(
    orderId: string,
    input: RecordManualPaymentRequest,
    options?: AdminMutationOptions
  ): Promise<ManualPaymentResult>;
  fulfillments: AdminOrderFulfillmentsResource;
  drafts: AdminOrderDraftsResource;
}
