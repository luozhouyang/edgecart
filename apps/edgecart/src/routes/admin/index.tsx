import { StatCard, Trend } from "@/components/admin/dashboard/dashboard-stats";
import { StoreInfoCard } from "@/components/store/store-info-card";
import { SelectField } from "@/components/common/select-field";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useDashboard } from "@/hooks/use-dashboard";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { formatMoney } from "@/lib/storefront/money";
import { useSession } from "@/lib/auth-client";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import {
  DollarSign,
  Package,
  ReceiptText,
  Users,
} from "lucide-react";

function DashboardPage() {
  const { isPending } = useSession();
  const { currentStore } = useCurrentStore();
  const { data, error, isLoading } = useDashboard();
  const [selectedCurrency, setSelectedCurrency] = useState<string | null>(null);

  if (isPending) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Skeleton className="h-8 w-8 rounded-full" />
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
        <Alert variant="destructive">{adminErrorMessage(error)}</Alert>
      )}

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-32 rounded-xl" />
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
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>Chart currency</span>
                    <SelectField
                      aria-label="Chart currency"
                      value={chartCurrencyCode}
                      onValueChange={(next) => setSelectedCurrency(next)}
                      options={currencyBreakdowns.map((entry) => ({
                        value: entry.currencyCode,
                        label: entry.currencyCode.toUpperCase(),
                      }))}
                      className="h-8 w-[4.5rem]"
                      size="sm"
                    />
                  </div>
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
                      <Button
                        key={entry.currencyCode}
                        type="button"
                        variant="outline"
                        onClick={() =>
                          setSelectedCurrency(entry.currencyCode)
                        }
                        aria-pressed={active}
                        className={`flex h-auto w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm whitespace-normal ${
                          active
                            ? "border-foreground/40 bg-muted/60 hover:bg-muted/60"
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
                      </Button>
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

export const Route = createFileRoute("/admin/")({
  head: () => ({ meta: [{ title: "Dashboard — EdgeCart" }] }),
  component: DashboardPage,
});
