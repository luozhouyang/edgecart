import { useCurrentStore } from "@/hooks/use-stores";
import { createAdminRequest } from "@/lib/admin/api";
import type { DashboardResponse } from "@edgecart/contract";
import { useMemo } from "react";
import useSWR from "swr";

export type {
  DashboardCurrencyBreakdown,
  DashboardMetric,
  DashboardSeriesPoint,
} from "@edgecart/contract";
export type { DashboardResponse };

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
