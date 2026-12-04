import type {
  CreatePaymentCollectionRequest,
  CreatePaymentSessionRequest,
  PaymentCollectionEntityResponse,
  StorefrontPaymentCollectionsResource,
  StorefrontPaymentProvidersResource,
  StorefrontProviders,
} from "@edgecart/contract";
import type { StorefrontRequest } from "../client";
import { segment } from "./_query";

function collectionPath(id: string): string {
  return `/store/payment-collections/${segment(id)}`;
}

export function createStorefrontPaymentCollectionsResource(
  request: StorefrontRequest
): StorefrontPaymentCollectionsResource {
  return {
    async create(input: CreatePaymentCollectionRequest) {
      const body = await request<PaymentCollectionEntityResponse>(
        "/store/payment-collections",
        { method: "POST", body: input }
      );
      return body.payment_collection;
    },

    async get(id: string) {
      const body = await request<PaymentCollectionEntityResponse>(
        collectionPath(id)
      );
      return body.payment_collection;
    },

    sessions: {
      async create(
        collectionId: string,
        input: CreatePaymentSessionRequest
      ) {
        const body = await request<PaymentCollectionEntityResponse>(
          `${collectionPath(collectionId)}/sessions`,
          { method: "POST", body: input }
        );
        return body.payment_collection;
      },

      async authorize(sessionId: string) {
        const body = await request<PaymentCollectionEntityResponse>(
          `/store/payment-sessions/${segment(sessionId)}/authorize`,
          { method: "POST" }
        );
        return body.payment_collection;
      },
    },
  };
}

export function createStorefrontPaymentProvidersResource(
  request: StorefrontRequest
): StorefrontPaymentProvidersResource {
  return {
    async get() {
      return await request<StorefrontProviders>("/store/payment-providers");
    },
  };
}
