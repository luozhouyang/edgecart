import { StoreInfoCard } from "@/components/store/store-info-card";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useDashboard } from "@/hooks/use-dashboard";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import { useSession } from "@/lib/auth-client";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DollarSign,
  Package,
  ReceiptText,
  Users,
} from "lucide-react";

export const Route = createFileRoute("/admin/")({
  head: () => ({ meta: [{ title: "Dashboard — EdgeCart" }] }),
  component: DashboardPage,
});

function Trend({ value }: { value: number }) {
  if (value === 0) {
    return (
      <span className="text-xs text-muted-foreground">No change</span>
    );
  }
  const positive = value > 0;
  return (
    <span
      className={`inline-flex items-center gap-1 text-xs ${
        positive ? "text-emerald-600" : "text-destructive"
      }`}
    >
      {positive ? (
        <ArrowUpIcon className="h-3 w-3" />
      ) : (
        <ArrowDownIcon className="h-3 w-3" />
      )}
      {Math.abs(value)}%
    </span>
  );
}

function StatCard({
  label,
  value,
  hint,
  icon,
}: {
  label: string;
  value: string;
  hint: ReactNode;
  icon: ReactNode;
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {label}
        </CardTitle>
        <span className="text-muted-foreground">{icon}</span>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">{value}</div>
        <div className="mt-1 text-xs text-muted-foreground">{hint}</div>
      </CardContent>
    </Card>
  );
}

function DashboardPage() {
  const { isPending } = useSession();
  const { currentStore } = useCurrentStore();
  const { data, error, isLoading } = useDashboard();
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null);

  if (isPending) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-foreground" />
      </div>
    );
  }

  if (!currentStore) {
    return (
      <div className="space-y-6 p-8">
        <div>
          <h2 className="text-2xl font-bold">Dashboard</h2>
          <p className="text-sm text-muted-foreground">
            The deployment store could not be loaded.
          </p>
        </div>
        <StoreInfoCard className="max-w-md" />
      </div>
    );
  }

  const currencyBreakdowns = data?.revenueByCurrency ?? [];
  const chartBreakdown =
    currencyBreakdowns.find(
      (entry) => entry.currencyCode === selectedCurrency
    ) ??
    currencyBreakdowns.find(
      (entry) => entry.currencyCode === data?.currencyCode
    ) ??
    currencyBreakdowns[0];
  const chartSeries = chartBreakdown?.series ?? data?.series ?? [];
  const chartCurrencyCode =
    chartBreakdown?.currencyCode ?? data?.currencyCode ?? "";
  const maxRevenue = Math.max(
    1,
    ...chartSeries.map((point) => point.revenue)
  );

  return (
    <div className="space-y-6 p-8">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
        <div>
          <h2 className="text-2xl font-bold">Dashboard</h2>
          <p className="text-sm text-muted-foreground">
            Overview of {currentStore.name} for the last{" "}
            {data?.rangeDays ?? 30} days.
          </p>
        </div>
        <StoreInfoCard className="w-full lg:w-80" />
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {adminErrorMessage(error)}
        </div>
      )}

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div
              key={index}
              className="h-32 animate-pulse rounded-xl bg-muted"
            />
          ))}
        </div>
      ) : data ? (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label={`Revenue (${data.currencyCode.toUpperCase()})`}
              value={formatMoney(data.revenue.current, data.currencyCode)}
              hint={
                <span className="flex flex-wrap items-center gap-2">
                  <Trend value={data.revenue.trend} />
                  <span>
                    Default currency · vs previous {data.rangeDays} days
                  </span>
                </span>
              }
              icon={<DollarSign className="h-4 w-4" />}
            />
            <StatCard
              label="Orders"
              value={String(data.orders.current)}
              hint={
                <span className="flex flex-wrap items-center gap-2">
                  <Trend value={data.orders.trend} />
                  <span>
                    All currencies · {data.orders.previous} in the prior
                    period
                  </span>
                </span>
              }
              icon={<ReceiptText className="h-4 w-4" />}
            />
            <StatCard
              label="Customers"
              value={String(data.customers.total)}
              hint={`${data.customers.newInRange} new in this period`}
              icon={<Users className="h-4 w-4" />}
            />
            <StatCard
              label="Products"
              value={String(data.products.total)}
              hint={`${data.products.published} published`}
              icon={<Package className="h-4 w-4" />}
            />
          </div>

          <div className="grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <CardTitle className="text-base">
                    Revenue by currency
                  </CardTitle>
                  <CardDescription>
                    Last 14 days · {chartCurrencyCode.toUpperCase()}
                  </CardDescription>
                </div>
                {currencyBreakdowns.length > 1 && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>Chart currency</span>
                    <select
                      aria-label="Chart currency"
                      value={chartCurrencyCode}
                      onChange={(event) =>
                        setSelectedCurrency(event.target.value)
                      }
                      className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
                    >
                      {currencyBreakdowns.map((entry) => (
                        <option
                          key={entry.currencyCode}
                          value={entry.currencyCode}
                        >
                          {entry.currencyCode.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="grid gap-2 sm:grid-cols-2">
                  {currencyBreakdowns.map((entry) => {
                    const active =
                      entry.currencyCode === chartCurrencyCode;
                    const isDefault =
                      entry.currencyCode === data.currencyCode;
                    return (
                      <button
                        key={entry.currencyCode}
                        type="button"
                        onClick={() =>
                          setSelectedCurrency(entry.currencyCode)
                        }
                        aria-pressed={active}
                        className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                          active
                            ? "border-foreground/40 bg-muted/60"
                            : "border-border hover:bg-muted/40"
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <span className="font-medium">
                            {entry.currencyCode.toUpperCase()}
                          </span>
                          {isDefault && (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-[0.65rem] text-muted-foreground">
                              Default
                            </span>
                          )}
                        </span>
                        <span className="text-right">
                          <span className="block font-medium">
                            {formatMoney(
                              entry.revenue.current,
                              entry.currencyCode
                            )}
                          </span>
                          <span className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
                            <Trend value={entry.revenue.trend} />
                            <span>
                              prior{" "}
                              {formatMoney(
                                entry.revenue.previous,
                                entry.currencyCode
                              )}
                            </span>
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex h-52 items-end gap-1.5">
                  {chartSeries.map((point) => {
                    const height =
                      point.revenue === 0
                        ? 2
                        : Math.max(
                            4,
                            (point.revenue / maxRevenue) * 100
                          );
                    return (
                      <div
                        key={point.date}
                        className="group flex flex-1 flex-col items-center justify-end gap-1"
                        title={`${point.date}: ${formatMoney(
                          point.revenue,
                          chartCurrencyCode
                        )} · ${point.orders} orders (${chartCurrencyCode.toUpperCase()})`}
                      >
                        <div
                          className="w-full rounded-t bg-foreground/80 transition-colors group-hover:bg-foreground"
                          style={{ height: `${height}%` }}
                        />
                        <span className="text-[0.6rem] text-muted-foreground">
                          {point.date.slice(5)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Recent orders</CardTitle>
                <CardDescription>Latest activity in this store</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {data.recentOrders.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No orders yet.
                  </p>
                ) : (
                  data.recentOrders.map((order) => (
                    <Link
                      key={order.id}
                      to="/admin/orders/$id"
                      params={{ id: order.id }}
                      className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                    >
                      <span className="flex flex-col">
                        <span className="font-medium">#{order.displayId}</span>
                        <span className="text-xs text-muted-foreground">
                          {order.email ?? "Guest"}
                        </span>
                      </span>
                      <span className="text-right">
                        <span className="block font-medium">
                          {formatMoney(order.total, order.currencyCode)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {order.paymentStatus.replaceAll("_", " ")}
                        </span>
                      </span>
                    </Link>
                  ))
                )}
                <Link
                  to="/admin/orders"
                  className="block pt-1 text-xs font-medium underline underline-offset-4"
                >
                  View all orders
                </Link>
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
