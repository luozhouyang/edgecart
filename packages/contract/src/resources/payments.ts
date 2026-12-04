import type {
  CapturePaymentRequest,
  RefundPaymentRequest,
} from "../dto/payment-inputs";
import type { PaymentCollectionDTO, PaymentDTO } from "../dto/payment";

export interface AdminMutationOptions {
  idempotencyKey?: string;
}

export interface AdminPaymentsResource {
  get(id: string): Promise<PaymentDTO>;
  capture(
    id: string,
    input: CapturePaymentRequest,
    options?: AdminMutationOptions
  ): Promise<PaymentCollectionDTO>;
  refund(
    id: string,
    input: RefundPaymentRequest,
    options?: AdminMutationOptions
  ): Promise<PaymentCollectionDTO>;
}
