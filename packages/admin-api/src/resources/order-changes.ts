import type { AdminMutationOptions, AdminOrderChangesResource, AdminOrderClaimsResource, AdminOrderExchangesResource, AdminOrderReturnsResource, CreateClaimRequest, CreateExchangeRequest, CreateReturnRequest, OrderChangeDTO, OrderClaimDTO, OrderExchangeDTO, OrderReturnDTO, ReceiveClaimRequest, ReceiveExchangeRequest, ReceiveReturnRequest, RefundClaimRequest, RefundExchangeRequest, RefundReturnRequest, OrderChangeEntityResponse, OrderReturnEntityResponse, OrderClaimEntityResponse, OrderExchangeEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment } from "./_query";

export function createOrderReturnsResource(
  request: AdminRequest
): AdminOrderReturnsResource {
  return {
    async list(orderId: string) {
      const body = await request<{ returns: OrderReturnDTO[] }>(
        `/orders/${segment(orderId)}/returns`
      );
      return body.returns;
    },

    async create(orderId: string, input: CreateReturnRequest) {
      const body = await request<OrderReturnEntityResponse>(
        `/orders/${segment(orderId)}/returns`,
        { method: "POST", body: input }
      );
      return body.return;
    },

    async get(id: string) {
      const body = await request<OrderReturnEntityResponse>(
        `/returns/${segment(id)}`
      );
      return body.return;
    },

    async receive(id: string, input: ReceiveReturnRequest) {
      const body = await request<OrderReturnEntityResponse>(
        `/returns/${segment(id)}/receive`,
        { method: "POST", body: input }
      );
      return body.return;
    },

    async refund(
      id: string,
      input: RefundReturnRequest,
      options?: AdminMutationOptions
    ) {
      const body = await request<OrderReturnEntityResponse>(
        `/returns/${segment(id)}/refund`,
        { method: "POST", body: input, idempotencyKey: options?.idempotencyKey }
      );
      return body.return;
    },

    async cancel(id: string) {
      const body = await request<OrderReturnEntityResponse>(
        `/returns/${segment(id)}/cancel`,
        { method: "POST" }
      );
      return body.return;
    },
  };
}

export function createOrderClaimsResource(
  request: AdminRequest
): AdminOrderClaimsResource {
  return {
    async list(orderId: string) {
      const body = await request<{ claims: OrderClaimDTO[] }>(
        `/orders/${segment(orderId)}/claims`
      );
      return body.claims;
    },

    async create(orderId: string, input: CreateClaimRequest) {
      const body = await request<OrderClaimEntityResponse>(
        `/orders/${segment(orderId)}/claims`,
        { method: "POST", body: input }
      );
      return body.claim;
    },

    async get(id: string) {
      const body = await request<OrderClaimEntityResponse>(
        `/claims/${segment(id)}`
      );
      return body.claim;
    },

    async receive(id: string, input: ReceiveClaimRequest) {
      const body = await request<OrderClaimEntityResponse>(
        `/claims/${segment(id)}/receive`,
        { method: "POST", body: input }
      );
      return body.claim;
    },

    async refund(
      id: string,
      input: RefundClaimRequest,
      options?: AdminMutationOptions
    ) {
      const body = await request<OrderClaimEntityResponse>(
        `/claims/${segment(id)}/refund`,
        { method: "POST", body: input, idempotencyKey: options?.idempotencyKey }
      );
      return body.claim;
    },
  };
}

export function createOrderExchangesResource(
  request: AdminRequest
): AdminOrderExchangesResource {
  return {
    async list(orderId: string) {
      const body = await request<{ exchanges: OrderExchangeDTO[] }>(
        `/orders/${segment(orderId)}/exchanges`
      );
      return body.exchanges;
    },

    async create(orderId: string, input: CreateExchangeRequest) {
      const body = await request<OrderExchangeEntityResponse>(
        `/orders/${segment(orderId)}/exchanges`,
        { method: "POST", body: input }
      );
      return body.exchange;
    },

    async get(id: string) {
      const body = await request<OrderExchangeEntityResponse>(
        `/exchanges/${segment(id)}`
      );
      return body.exchange;
    },

    async receive(id: string, input: ReceiveExchangeRequest) {
      const body = await request<OrderExchangeEntityResponse>(
        `/exchanges/${segment(id)}/receive`,
        { method: "POST", body: input }
      );
      return body.exchange;
    },

    async refund(
      id: string,
      input: RefundExchangeRequest,
      options?: AdminMutationOptions
    ) {
      const body = await request<OrderExchangeEntityResponse>(
        `/exchanges/${segment(id)}/refund`,
        { method: "POST", body: input, idempotencyKey: options?.idempotencyKey }
      );
      return body.exchange;
    },
  };
}

export function createOrderChangesResource(
  request: AdminRequest
): AdminOrderChangesResource {
  return {
    async list(orderId: string) {
      const body = await request<{ order_changes: OrderChangeDTO[] }>(
        `/orders/${segment(orderId)}/order-changes`
      );
      return body.order_changes;
    },

    async get(id: string) {
      const body = await request<OrderChangeEntityResponse>(
        `/order-changes/${segment(id)}`
      );
      return body.order_change;
    },

    async confirm(id: string) {
      const body = await request<OrderChangeEntityResponse>(
        `/order-changes/${segment(id)}/confirm`,
        { method: "POST" }
      );
      return body.order_change;
    },

    async decline(id: string) {
      const body = await request<OrderChangeEntityResponse>(
        `/order-changes/${segment(id)}/decline`,
        { method: "POST" }
      );
      return body.order_change;
    },

    async cancel(id: string) {
      const body = await request<OrderChangeEntityResponse>(
        `/order-changes/${segment(id)}/cancel`,
        { method: "POST" }
      );
      return body.order_change;
    },
  };
}
