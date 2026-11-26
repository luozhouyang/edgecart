import { useCurrentStore } from "@/hooks/use-stores";
import { createAdminRequest } from "@/lib/admin/api";
import type {
  FulfillmentDTO,
  OrderDTO,
  PaymentCollectionDTO,
} from "@edgecart/commerce";
import { useMemo } from "react";
import useSWR from "swr";

export interface AdminOrderListResponse {
  orders: OrderDTO[];
  count: number;
  offset: number;
  limit: number;
}

export interface AdminOrderResponse {
  order: OrderDTO;
}

export interface AdminCollectionListResponse {
  payment_collections: PaymentCollectionDTO[];
  count: number;
  offset: number;
  limit: number;
}

export interface AdminCollectionResponse {
  payment_collection: PaymentCollectionDTO;
}

export function useAdminRequest() {
  const { currentStoreId } = useCurrentStore();
  const request = useMemo(
    () => (currentStoreId ? createAdminRequest(currentStoreId) : null),
    [currentStoreId]
  );
  return { storeId: currentStoreId, request };
}


export interface OrderListQuery {
  status?: string;
  paymentStatus?: string;
  fulfillmentStatus?: string;
  limit?: number;
  offset?: number;
}

export function useAdminOrders(query: OrderListQuery) {
  const { storeId, request } = useAdminRequest();
  const search = new URLSearchParams();
  search.set("limit", String(query.limit ?? 20));
  search.set("offset", String(query.offset ?? 0));
  if (query.status) search.set("status", query.status);
  if (query.paymentStatus) search.set("payment_status", query.paymentStatus);
  if (query.fulfillmentStatus) {
    search.set("fulfillment_status", query.fulfillmentStatus);
  }
  const searchString = search.toString();

  const { data, error, isLoading, mutate } = useSWR<AdminOrderListResponse>(
    storeId ? ["admin-orders", storeId, searchString] : null,
    () => request!<AdminOrderListResponse>(`/orders?${searchString}`),
    { revalidateOnFocus: false }
  );

  return { data, error, isLoading, mutate };
}

export function useAdminOrder(orderId: string) {
  const { storeId, request } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<AdminOrderResponse>(
    storeId ? ["admin-order", storeId, orderId] : null,
    () =>
      request!<AdminOrderResponse>(`/orders/${orderId}`),
    { revalidateOnFocus: false }
  );
  return { order: data?.order ?? null, error, isLoading, mutate };
}

export interface AdminFulfillmentListResponse {
  fulfillments: FulfillmentDTO[];
}

export function useOrderFulfillments(orderId: string | null) {
  const { storeId, request } = useAdminRequest();
  const { data, error, isLoading, mutate } =
    useSWR<AdminFulfillmentListResponse>(
      storeId && orderId ? ["admin-order-fulfillments", storeId, orderId] : null,
      () =>
        request!<AdminFulfillmentListResponse>(
          `/orders/${orderId}/fulfillments`
        ),
      { revalidateOnFocus: false }
    );

  return {
    fulfillments: data?.fulfillments ?? [],
    error,
    isLoading,
    mutate,
  };
}

export function useOrderPaymentCollection(order: OrderDTO | null) {
  const { storeId, request } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<AdminCollectionListResponse>(
    storeId && order
      ? ["admin-order-collections", storeId, order.id]
      : null,
    () =>
      request!<AdminCollectionListResponse>(
        `/payment-collections?order_id=${encodeURIComponent(order!.id)}&limit=1`
      ),
    { revalidateOnFocus: false }
  );

  return {
    collection: data?.payment_collections[0] ?? null,
    error,
    isLoading,
    mutate,
  };
}
