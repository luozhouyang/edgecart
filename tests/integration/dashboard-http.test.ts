import { beforeEach, describe, expect, test } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  currency,
  order,
  orderSummary,
  storeCurrency,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const EMAIL = "dashboard@example.com";
let cookie = "";
let storeId = "";
let db: CommerceDatabase;

interface DashboardMetricBody {
  current: number;
  previous: number;
  trend: number;
}

interface DashboardSeriesPointBody {
  date: string;
  revenue: number;
  orders: number;
}

interface DashboardCurrencyBreakdownBody {
  currencyCode: string;
  orders: DashboardMetricBody;
  revenue: DashboardMetricBody;
  series: DashboardSeriesPointBody[];
}

interface DashboardBody {
  currencyCode: string;
  rangeDays: number;
  orders: DashboardMetricBody;
  revenue: DashboardMetricBody;
  revenueByCurrency: DashboardCurrencyBreakdownBody[];
  customers: { total: number; newInRange: number };
  products: { total: number; published: number };
  series: DashboardSeriesPointBody[];
  recentOrders: { id: string }[];
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  cookie = await signUpAndSignIn(EMAIL);
  await addStoreMember(storeId, EMAIL);
});

async function insertCurrency(
  code: string,
  symbol: string,
  name: string
): Promise<void> {
  await db.insert(currency).values({
    code,
    symbol,
    symbolNative: symbol,
    name,
    decimalDigits: 2,
  } as never);
}

async function insertOrder(input: {
  id: string;
  displayId: number;
  total: number;
  createdAt: Date;
  status?: "pending" | "completed" | "canceled";
  currency?: string;
}) {
  await db.insert(order).values({
    id: input.id,
    storeId,
    cartId: `cart_${input.id}`,
    displayId: input.displayId,
    currencyCode: input.currency ?? "usd",
    email: "buyer@example.com",
    status: input.status ?? "completed",
    createdAt: input.createdAt,
  } as never);
  await db.insert(orderSummary).values({
    id: `sum_${input.id}`,
    storeId,
    orderId: input.id,
    version: 1,
    totals: { total: input.total },
  } as never);
}

async function dashboardRequest(): Promise<Response> {
  return await app.request("http://localhost/api/dashboard", {
    headers: { cookie, "x-store-id": storeId },
  });
}

async function dashboardBody(): Promise<DashboardBody> {
  const res = await dashboardRequest();
  expect(res.status).toBe(200);
  return (await res.json()) as DashboardBody;
}

function sumSeries(
  series: DashboardSeriesPointBody[],
  field: "revenue" | "orders"
): number {
  return series.reduce((total, point) => total + point[field], 0);
}

describe("admin dashboard metrics", () => {
  test("aggregates current and previous periods in the store currency", async () => {
    const now = Date.now();
    await insertOrder({
      id: "ord_current",
      displayId: 1,
      total: 5_000,
      createdAt: new Date(now - 60 * 60 * 1000),
    });
    await insertOrder({
      id: "ord_previous",
      displayId: 2,
      total: 2_000,
      createdAt: new Date(now - 40 * 24 * 60 * 60 * 1000),
    });
    await insertOrder({
      id: "ord_canceled",
      displayId: 3,
      total: 99_000,
      createdAt: new Date(now - 60 * 60 * 1000),
      status: "canceled",
    });

    const body = await dashboardBody();

    expect(body.currencyCode).toBe("usd");
    expect(body.orders.current).toBe(1);
    expect(body.orders.previous).toBe(1);
    expect(body.orders.trend).toBe(0);
    expect(body.revenue.current).toBe(5_000);
    expect(body.revenue.previous).toBe(2_000);
    expect(body.revenue.trend).toBe(150);
    expect(body.customers.total).toBe(0);
    expect(body.products.total).toBe(1);
    expect(body.products.published).toBe(1);
    expect(body.revenueByCurrency).toHaveLength(1);
    expect(body.revenueByCurrency[0]).toMatchObject({
      currencyCode: "usd",
      orders: { current: 1, previous: 1, trend: 0 },
      revenue: { current: 5_000, previous: 2_000, trend: 150 },
    });
    expect(body.series).toHaveLength(14);
    // Canceled orders are excluded from the trend/revenue totals.
    expect(sumSeries(body.series, "revenue")).toBe(5_000);
    expect(sumSeries(body.series, "orders")).toBe(1);
    expect(body.recentOrders.length).toBeGreaterThan(0);
  });

  test("counts non-default-currency orders and breaks revenue out by currency", async () => {
    const now = Date.now();
    await insertCurrency("eur", "€", "Euro");
    await insertOrder({
      id: "ord_usd",
      displayId: 1,
      total: 5_000,
      createdAt: new Date(now - 60 * 60 * 1000),
    });
    await insertOrder({
      id: "ord_eur",
      displayId: 2,
      total: 7_000,
      createdAt: new Date(now - 60 * 60 * 1000),
      currency: "eur",
    });

    const body = await dashboardBody();

    expect(body.currencyCode).toBe("usd");
    expect(body.orders.current).toBe(2);
    // Headline revenue stays in the default currency (no mixed-currency sum).
    expect(body.revenue.current).toBe(5_000);
    expect(sumSeries(body.series, "orders")).toBe(2);
    expect(sumSeries(body.series, "revenue")).toBe(5_000);

    expect(body.revenueByCurrency.map((entry) => entry.currencyCode)).toEqual([
      "usd",
      "eur",
    ]);
    expect(body.revenueByCurrency[0]).toMatchObject({
      currencyCode: "usd",
      revenue: { current: 5_000, previous: 0, trend: 100 },
      orders: { current: 1, previous: 0, trend: 100 },
    });
    expect(sumSeries(body.revenueByCurrency[0]!.series, "revenue")).toBe(5_000);
    expect(sumSeries(body.revenueByCurrency[0]!.series, "orders")).toBe(1);
    expect(body.revenueByCurrency[1]).toMatchObject({
      currencyCode: "eur",
      revenue: { current: 7_000, previous: 0, trend: 100 },
      orders: { current: 1, previous: 0, trend: 100 },
    });
    expect(sumSeries(body.revenueByCurrency[1]!.series, "revenue")).toBe(7_000);
    expect(sumSeries(body.revenueByCurrency[1]!.series, "orders")).toBe(1);
  });

  test("reports per-currency revenue and trends across current and previous periods", async () => {
    const now = Date.now();
    await insertCurrency("eur", "€", "Euro");
    await insertCurrency("gbp", "£", "British Pound");
    await insertOrder({
      id: "ord_usd_current",
      displayId: 1,
      total: 5_000,
      createdAt: new Date(now - 60 * 60 * 1000),
    });
    await insertOrder({
      id: "ord_usd_previous",
      displayId: 2,
      total: 2_000,
      createdAt: new Date(now - 40 * 24 * 60 * 60 * 1000),
    });
    await insertOrder({
      id: "ord_eur_current",
      displayId: 3,
      total: 7_000,
      createdAt: new Date(now - 2 * 60 * 60 * 1000),
      currency: "eur",
    });
    await insertOrder({
      id: "ord_eur_previous",
      displayId: 4,
      total: 14_000,
      createdAt: new Date(now - 40 * 24 * 60 * 60 * 1000),
      currency: "eur",
    });
    await insertOrder({
      id: "ord_eur_canceled",
      displayId: 5,
      total: 99_000,
      createdAt: new Date(now - 60 * 60 * 1000),
      status: "canceled",
      currency: "eur",
    });
    await insertOrder({
      id: "ord_gbp_previous",
      displayId: 6,
      total: 4_000,
      createdAt: new Date(now - 40 * 24 * 60 * 60 * 1000),
      currency: "gbp",
    });

    const body = await dashboardBody();

    expect(body.currencyCode).toBe("usd");
    expect(body.orders).toEqual({ current: 2, previous: 3, trend: -33.3 });
    expect(body.revenue).toEqual({ current: 5_000, previous: 2_000, trend: 150 });
    expect(body.revenueByCurrency.map((entry) => entry.currencyCode)).toEqual([
      "usd",
      "eur",
      "gbp",
    ]);

    const [usd, eur, gbp] = body.revenueByCurrency;
    expect(usd).toMatchObject({
      currencyCode: "usd",
      orders: { current: 1, previous: 1, trend: 0 },
      revenue: { current: 5_000, previous: 2_000, trend: 150 },
    });
    expect(usd!.series).toHaveLength(14);
    expect(sumSeries(usd!.series, "revenue")).toBe(5_000);
    expect(sumSeries(usd!.series, "orders")).toBe(1);

    expect(eur).toMatchObject({
      currencyCode: "eur",
      orders: { current: 1, previous: 1, trend: 0 },
      revenue: { current: 7_000, previous: 14_000, trend: -50 },
    });
    expect(eur!.series).toHaveLength(14);
    expect(sumSeries(eur!.series, "revenue")).toBe(7_000);
    expect(sumSeries(eur!.series, "orders")).toBe(1);

    expect(gbp).toMatchObject({
      currencyCode: "gbp",
      orders: { current: 0, previous: 1, trend: -100 },
      revenue: { current: 0, previous: 4_000, trend: -100 },
    });
    expect(gbp!.series).toHaveLength(14);
    expect(
      gbp!.series.every((point) => point.revenue === 0 && point.orders === 0)
    ).toBe(true);

    expect(body.series).toHaveLength(14);
    expect(sumSeries(body.series, "revenue")).toBe(5_000);
    expect(sumSeries(body.series, "orders")).toBe(2);
  });

  test("returns zeroed default-currency data when there are no orders", async () => {
    const body = await dashboardBody();

    expect(body.currencyCode).toBe("usd");
    expect(body.orders).toEqual({ current: 0, previous: 0, trend: 0 });
    expect(body.revenue).toEqual({ current: 0, previous: 0, trend: 0 });
    expect(body.revenueByCurrency).toHaveLength(1);
    const primary = body.revenueByCurrency[0]!;
    expect(primary.currencyCode).toBe("usd");
    expect(primary.orders).toEqual({ current: 0, previous: 0, trend: 0 });
    expect(primary.revenue).toEqual({ current: 0, previous: 0, trend: 0 });
    expect(primary.series).toHaveLength(14);
    expect(sumSeries(primary.series, "revenue")).toBe(0);
    expect(sumSeries(primary.series, "orders")).toBe(0);
    expect(body.series).toHaveLength(14);
    expect(
      body.series.every((point) => point.revenue === 0 && point.orders === 0)
    ).toBe(true);
  });

  test("keeps the configured default currency primary even with no orders in it", async () => {
    const now = Date.now();
    await insertCurrency("eur", "€", "Euro");
    await db.insert(storeCurrency).values([
      { id: "sc_eur", storeId, currencyCode: "eur", isDefault: true },
      { id: "sc_usd", storeId, currencyCode: "usd", isDefault: false },
    ] as never);
    await insertOrder({
      id: "ord_usd",
      displayId: 1,
      total: 5_000,
      createdAt: new Date(now - 60 * 60 * 1000),
    });

    const body = await dashboardBody();

    expect(body.currencyCode).toBe("eur");
    expect(body.revenue).toEqual({ current: 0, previous: 0, trend: 0 });
    expect(body.orders).toEqual({ current: 1, previous: 0, trend: 100 });
    expect(body.revenueByCurrency.map((entry) => entry.currencyCode)).toEqual([
      "eur",
      "usd",
    ]);
    expect(body.revenueByCurrency[0]).toMatchObject({
      currencyCode: "eur",
      orders: { current: 0, previous: 0, trend: 0 },
      revenue: { current: 0, previous: 0, trend: 0 },
    });
    expect(body.revenueByCurrency[1]).toMatchObject({
      currencyCode: "usd",
      orders: { current: 1, previous: 0, trend: 100 },
      revenue: { current: 5_000, previous: 0, trend: 100 },
    });
    expect(sumSeries(body.series, "revenue")).toBe(0);
    expect(sumSeries(body.series, "orders")).toBe(1);
  });

  test("includes the whole oldest UTC day in the series", async () => {
    const now = new Date();
    const todayStart = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate()
    );
    const oldestDayStart = todayStart - 13 * 24 * 60 * 60 * 1000;
    await insertOrder({
      id: "ord_early",
      displayId: 1,
      total: 1_200,
      createdAt: new Date(oldestDayStart + 2 * 60 * 60 * 1000),
    });

    const body = await dashboardBody();

    expect(body.series).toHaveLength(14);
    expect(body.series[0]!.orders).toBe(1);
    expect(body.series[0]!.revenue).toBe(1_200);
  });

  test("requires a session", async () => {
    const res = await app.request("http://localhost/api/dashboard", {
      headers: { "x-store-id": storeId },
    });
    expect(res.status).toBe(401);
  });
});
