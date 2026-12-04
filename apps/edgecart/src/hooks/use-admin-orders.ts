import { useAdminRequest } from "@/hooks/use-admin-request";
import type { OrderStatus, FulfillmentDTO, OrderDTO, PaymentCollectionListResponse, OrderListResponse } from "@edgecart/contract";
import useSWR from "swr";

export interface OrderListQuery {
  status?: OrderStatus;
  paymentStatus?: string;
  fulfillmentStatus?: string;
  limit?: number;
  offset?: number;
}

export function useAdminOrders(query: OrderListQuery) {
  const { storeId, api } = useAdminRequest();
  const key = JSON.stringify(query);

  const { data, error, isLoading, mutate } = useSWR<
    OrderListResponse
  >(
    storeId && api ? ["admin-orders", storeId, key] : null,
    () => {
      if (!api) {
        throw new Error("Select a store before loading orders");
      }
      return api.orders.list({
        status: query.status,
        payment_status: query.paymentStatus,
        fulfillment_status: query.fulfillmentStatus,
        limit: query.limit,
        offset: query.offset,
      });
    },
    { revalidateOnFocus: false }
  );

  return { data, error, isLoading, mutate };
}

export function useAdminOrder(orderId: string) {
  const { storeId, api } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<OrderDTO>(
    storeId && api ? ["admin-order", storeId, orderId] : null,
    () => {
      if (!api) {
        throw new Error("Select a store before loading an order");
      }
      return api.orders.get(orderId);
    },
    { revalidateOnFocus: false }
  );

  return { order: data ?? null, error, isLoading, mutate };
}

export function useOrderFulfillments(orderId: string | null) {
  const { storeId, api } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<FulfillmentDTO[]>(
    storeId && api && orderId ? ["admin-order-fulfillments", storeId, orderId] : null,
    () => {
      if (!api || !orderId) {
        throw new Error("Select an order before loading fulfillments");
      }
      return api.orders.fulfillments.list(orderId);
    },
    { revalidateOnFocus: false }
  );

  return {
    fulfillments: data ?? [],
    error,
    isLoading,
    mutate,
  };
}

export function useOrderPaymentCollection(order: OrderDTO | null) {
  const { storeId, api } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<
    PaymentCollectionListResponse
  >(
    storeId && api && order
      ? ["admin-order-collections", storeId, order.id]
      : null,
    () => {
      if (!api || !order) {
        throw new Error("Select an order before loading its payment");
      }
      return api.paymentCollections.list({
        order_id: order.id,
        limit: 1,
      });
    },
    { revalidateOnFocus: false }
  );

  return {
    collection: data?.payment_collections[0] ?? null,
    error,
    isLoading,
    mutate,
  };
}
