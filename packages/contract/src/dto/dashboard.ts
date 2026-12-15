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

export interface DashboardCurrencyBreakdown {
  currencyCode: string;
  orders: DashboardMetric;
  revenue: DashboardMetric;
  series: DashboardSeriesPoint[];
}

export interface DashboardResponse {
  /** Store default currency used for the headline `revenue` and `series`. */
  currencyCode: string;
  rangeDays: number;
  /** Order counts across all currencies. */
  orders: DashboardMetric;
  /** Revenue for the default `currencyCode` only, kept for existing consumers. */
  revenue: DashboardMetric;
  /**
   * Per-currency totals and 14-day series. Always includes the default
   * currency first (even with zero activity), followed by any other order
   * currencies sorted by code.
   */
  revenueByCurrency: DashboardCurrencyBreakdown[];
  customers: { total: number; newInRange: number };
  products: { total: number; published: number };
  /** Headline series: default-currency revenue with all-currency order counts. */
  series: DashboardSeriesPoint[];
  recentOrders: OrderDTO[];
}
