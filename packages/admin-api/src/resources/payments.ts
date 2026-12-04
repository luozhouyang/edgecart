import type { AdminMutationOptions, AdminPaymentsResource, CapturePaymentRequest, RefundPaymentRequest, PaymentCollectionEntityResponse, PaymentEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";

function paymentPath(id: string): string {
  return `/payments/${encodeURIComponent(id)}`;
}

export function createPaymentsResource(
  request: AdminRequest
): AdminPaymentsResource {
  return {
    async get(id: string) {
      const body = await request<PaymentEntityResponse>(
        paymentPath(id)
      );
      return body.payment;
    },

    async capture(
      id: string,
      input: CapturePaymentRequest,
      options?: AdminMutationOptions
    ) {
      const body = await request<
        PaymentCollectionEntityResponse
      >(`${paymentPath(id)}/capture`, {
        method: "POST",
        body: input,
        idempotencyKey: options?.idempotencyKey,
      });
      return body.payment_collection;
    },

    async refund(
      id: string,
      input: RefundPaymentRequest,
      options?: AdminMutationOptions
    ) {
      const body = await request<
        PaymentCollectionEntityResponse
      >(`${paymentPath(id)}/refund`, {
        method: "POST",
        body: input,
        idempotencyKey: options?.idempotencyKey,
      });
      return body.payment_collection;
    },
  };
}
