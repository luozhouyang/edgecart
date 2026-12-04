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
  currencyCode: string;
  rangeDays: number;
  orders: DashboardMetric;
  revenue: DashboardMetric;
  customers: { total: number; newInRange: number };
  products: { total: number; published: number };
  series: DashboardSeriesPoint[];
  recentOrders: OrderDTO[];
}
