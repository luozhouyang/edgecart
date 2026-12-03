import { beforeEach, describe, expect, test } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  currency,
  order,
  orderSummary,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const EMAIL = "dashboard@example.com";
let cookie = "";
let storeId = "";
let db: CommerceDatabase;

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  cookie = await signUpAndSignIn(EMAIL);
  await addStoreMember(storeId, EMAIL);
});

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

    const res = await dashboardRequest();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      currency_code: string;
      orders: { current: number; previous: number; trend: number };
      revenue: { current: number; previous: number; trend: number };
      customers: { total: number };
      products: { total: number; published: number };
      series: { date: string; revenue: number; orders: number }[];
      recent_orders: { id: string }[];
    };

    expect(body.currency_code).toBe("usd");
    expect(body.orders.current).toBe(1);
    expect(body.orders.previous).toBe(1);
    expect(body.orders.trend).toBe(0);
    expect(body.revenue.current).toBe(5_000);
    expect(body.revenue.previous).toBe(2_000);
    expect(body.revenue.trend).toBe(150);
    expect(body.customers.total).toBe(0);
    expect(body.products.total).toBe(1);
    expect(body.products.published).toBe(1);
    expect(body.series).toHaveLength(14);
    // Canceled orders are excluded from the trend/revenue totals.
    expect(body.series.reduce((sum, point) => sum + point.revenue, 0)).toBe(
      5_000
    );
    expect(body.recent_orders.length).toBeGreaterThan(0);
  });

  test("counts non-default-currency orders but keeps revenue in one currency", async () => {
    const now = Date.now();
    await db.insert(currency).values({
      code: "eur",
      symbol: "€",
      symbolNative: "€",
      name: "Euro",
      decimalDigits: 2,
    } as never);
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

    const res = await dashboardRequest();
    const body = (await res.json()) as {
      orders: { current: number };
      revenue: { current: number };
      series: { revenue: number; orders: number }[];
    };

    expect(body.orders.current).toBe(2);
    expect(body.revenue.current).toBe(5_000);
    expect(body.series.reduce((sum, point) => sum + point.orders, 0)).toBe(2);
    expect(body.series.reduce((sum, point) => sum + point.revenue, 0)).toBe(
      5_000
    );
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

    const res = await dashboardRequest();
    const body = (await res.json()) as {
      series: { date: string; revenue: number; orders: number }[];
    };

    expect(body.series).toHaveLength(14);
    expect(body.series[0].orders).toBe(1);
    expect(body.series[0].revenue).toBe(1_200);
  });

  test("requires a session", async () => {
    const res = await app.request("http://localhost/api/dashboard", {
      headers: { "x-store-id": storeId },
    });
    expect(res.status).toBe(401);
  });
});
