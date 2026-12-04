import type { PaymentCollectionDTO } from "../dto/payment";
import type {
  CreatePaymentCollectionRequest,
  CreatePaymentSessionRequest,
} from "../dto/payment-inputs";
import type { StorefrontProviders } from "../dto/storefront";

export interface StorefrontPaymentSessionsResource {
  create(
    collectionId: string,
    input: CreatePaymentSessionRequest
  ): Promise<PaymentCollectionDTO>;
  authorize(sessionId: string): Promise<PaymentCollectionDTO>;
}

export interface StorefrontPaymentCollectionsResource {
  create(input: CreatePaymentCollectionRequest): Promise<PaymentCollectionDTO>;
  get(id: string): Promise<PaymentCollectionDTO>;
  sessions: StorefrontPaymentSessionsResource;
}

export interface StorefrontPaymentProvidersResource {
  get(): Promise<StorefrontProviders>;
}
