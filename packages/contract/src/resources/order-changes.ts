import type { DeletedResponse } from "../common/pagination";
import type {
  OrderChangeDTO,
  OrderClaimDTO,
  OrderExchangeDTO,
  OrderReturnDTO,
} from "../dto/order-change";
import type {
  CreateClaimRequest,
  CreateExchangeRequest,
  CreateReturnRequest,
  ReceiveClaimRequest,
  ReceiveExchangeRequest,
  ReceiveReturnRequest,
  RefundClaimRequest,
  RefundExchangeRequest,
  RefundReturnRequest,
} from "../dto/order-change-inputs";
import type { AdminMutationOptions } from "./payments";

export interface AdminOrderReturnsResource {
  list(orderId: string): Promise<OrderReturnDTO[]>;
  create(orderId: string, input: CreateReturnRequest): Promise<OrderReturnDTO>;
  get(id: string): Promise<OrderReturnDTO>;
  receive(id: string, input: ReceiveReturnRequest): Promise<OrderReturnDTO>;
  refund(
    id: string,
    input: RefundReturnRequest,
    options?: AdminMutationOptions
  ): Promise<OrderReturnDTO>;
  cancel(id: string): Promise<OrderReturnDTO>;
}

export interface AdminOrderClaimsResource {
  list(orderId: string): Promise<OrderClaimDTO[]>;
  create(orderId: string, input: CreateClaimRequest): Promise<OrderClaimDTO>;
  get(id: string): Promise<OrderClaimDTO>;
  receive(id: string, input: ReceiveClaimRequest): Promise<OrderClaimDTO>;
  refund(
    id: string,
    input: RefundClaimRequest,
    options?: AdminMutationOptions
  ): Promise<OrderClaimDTO>;
}

export interface AdminOrderExchangesResource {
  list(orderId: string): Promise<OrderExchangeDTO[]>;
  create(orderId: string, input: CreateExchangeRequest): Promise<OrderExchangeDTO>;
  get(id: string): Promise<OrderExchangeDTO>;
  receive(id: string, input: ReceiveExchangeRequest): Promise<OrderExchangeDTO>;
  refund(
    id: string,
    input: RefundExchangeRequest,
    options?: AdminMutationOptions
  ): Promise<OrderExchangeDTO>;
}

export interface AdminOrderChangesResource {
  list(orderId: string): Promise<OrderChangeDTO[]>;
  get(id: string): Promise<OrderChangeDTO>;
  confirm(id: string): Promise<OrderChangeDTO>;
  decline(id: string): Promise<OrderChangeDTO>;
  cancel(id: string): Promise<OrderChangeDTO>;
}
