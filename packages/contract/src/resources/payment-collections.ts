import type { ListResponse } from "../common/pagination";
import type { PaymentCollectionDTO } from "../dto/payment";

export interface PaymentCollectionListQuery {
  status?: string;
  orderId?: string;
  cartId?: string;
  limit?: number;
  offset?: number;
  order?: string;
}

export interface AdminPaymentCollectionsResource {
  list(
    query?: PaymentCollectionListQuery
  ): Promise<ListResponse<"paymentCollections", PaymentCollectionDTO>>;
  get(id: string): Promise<PaymentCollectionDTO>;
}
