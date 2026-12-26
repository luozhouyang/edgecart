import { useAdminApi } from "@/hooks/use-admin-api";
import { useQuery } from "@tanstack/react-query";
import type {
  FulfillmentDTO,
  OrderStatus,
  PaymentCollectionListResponse,
  OrderDTO,
  OrderListResponse,
} from "@edgecart/contract";

export interface OrderListQuery {
  status?: OrderStatus;
  paymentStatus?: string;
  fulfillmentStatus?: string;
  limit?: number;
  offset?: number;
}

export function useAdminOrders(query: OrderListQuery, enabled = true) {
  const { storeId, api } = useAdminApi();
  const key = JSON.stringify(query);

  const { data, error, isLoading, refetch: mutate } = useQuery<
    OrderListResponse
  >({
    queryKey: ["admin-orders", storeId ?? "none", key],
    queryFn: () =>
      api!.orders.list({
        status: query.status,
        paymentStatus: query.paymentStatus,
        fulfillmentStatus: query.fulfillmentStatus,
        limit: query.limit,
        offset: query.offset,
      }),
    enabled: Boolean(enabled && storeId && api),
  });

  return { data, error, isLoading, mutate };
}

export function useAdminOrder(orderId: string) {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, refetch: mutate } = useQuery<OrderDTO>({
    queryKey: ["admin-order", storeId ?? "none", orderId],
    queryFn: () => api!.orders.get(orderId),
    enabled: Boolean(storeId && api),
  });

  return { order: data ?? null, error, isLoading, mutate };
}

export function useOrderFulfillments(orderId: string | null) {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, refetch: mutate } = useQuery<
    FulfillmentDTO[]
  >({
    queryKey: ["admin-order-fulfillments", storeId ?? "none", orderId],
    queryFn: () => api!.orders.fulfillments.list(orderId!),
    enabled: Boolean(storeId && api && orderId),
  });

  return {
    fulfillments: data ?? [],
    error,
    isLoading,
    mutate,
  };
}

export function useOrderPaymentCollection(order: OrderDTO | null) {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, refetch: mutate } = useQuery<
    PaymentCollectionListResponse
  >({
    queryKey: ["admin-order-collections", storeId ?? "none", order?.id],
    queryFn: () =>
      api!.paymentCollections.list({
        orderId: order!.id,
        limit: 1,
      }),
    enabled: Boolean(storeId && api && order),
  });

  return {
    collection: data?.paymentCollections[0] ?? null,
    error,
    isLoading,
    mutate,
  };
}
