import type { ListResponse } from "../common/pagination";
import type { PaymentCollectionDTO } from "../dto/payment";

export interface PaymentCollectionListQuery {
  status?: string;
  order_id?: string;
  cart_id?: string;
  limit?: number;
  offset?: number;
  order?: string;
}

export interface AdminPaymentCollectionsResource {
  list(
    query?: PaymentCollectionListQuery
  ): Promise<ListResponse<"payment_collections", PaymentCollectionDTO>>;
  get(id: string): Promise<PaymentCollectionDTO>;
}
