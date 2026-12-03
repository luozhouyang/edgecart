import { useCurrentStore } from "@/hooks/use-stores";
import { createAdminRequest } from "@/lib/admin/api";
import type { OrderDTO } from "@edgecart/commerce";
import { useMemo } from "react";
import useSWR from "swr";

export interface DashboardMetric {
  current: number;
  previous: number;
  trend: number;
}

export interface DashboardSeriesPoint {
  date: string;
  revenue: number;
  orders: number;
}

export interface DashboardResponse {
  currency_code: string;
  range_days: number;
  orders: DashboardMetric;
  revenue: DashboardMetric;
  customers: { total: number; new_in_range: number };
  products: { total: number; published: number };
  series: DashboardSeriesPoint[];
  recent_orders: OrderDTO[];
}

export function useDashboard() {
  const { currentStoreId } = useCurrentStore();
  const request = useMemo(
    () => (currentStoreId ? createAdminRequest(currentStoreId) : null),
    [currentStoreId]
  );
  const { data, error, isLoading, mutate } = useSWR<DashboardResponse>(
    currentStoreId ? ["admin-dashboard", currentStoreId] : null,
    () => request!<DashboardResponse>("/dashboard"),
    { revalidateOnFocus: false }
  );

  return { data, error, isLoading, mutate };
}
