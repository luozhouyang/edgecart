import { useAdminApi } from "@/hooks/use-admin-api";
import { useQuery } from "@tanstack/react-query";
import type { DashboardResponse } from "@edgecart/contract";

export type {
  DashboardCurrencyBreakdown,
  DashboardMetric,
  DashboardSeriesPoint,
} from "@edgecart/contract";
export type { DashboardResponse };

export function useDashboard() {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, refetch: mutate } = useQuery<
    DashboardResponse
  >({
    queryKey: ["admin-dashboard", storeId ?? "none"],
    queryFn: () => api!.dashboard.get(),
    enabled: Boolean(storeId && api),
  });

  return { data, error, isLoading, mutate };
}
