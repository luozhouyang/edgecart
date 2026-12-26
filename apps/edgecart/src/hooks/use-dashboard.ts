import { useAdminApi } from "@/hooks/use-admin-api";
import type { DashboardResponse } from "@edgecart/contract";
import useSWR from "swr";

export type {
  DashboardCurrencyBreakdown,
  DashboardMetric,
  DashboardSeriesPoint,
} from "@edgecart/contract";
export type { DashboardResponse };

export function useDashboard() {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, mutate } = useSWR<DashboardResponse>(
    storeId && api ? ["admin-dashboard", storeId] : null,
    () => {
      if (!api) {
        throw new Error("Select a store before loading the dashboard");
      }
      return api.dashboard.get();
    },
    { revalidateOnFocus: false }
  );

  return { data, error, isLoading, mutate };
}
