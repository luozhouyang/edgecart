import type { OrderDTO } from "./order";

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
