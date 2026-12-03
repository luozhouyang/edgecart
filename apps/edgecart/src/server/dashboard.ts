import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    customer,
    listOrdersForStore,
    order,
    orderSummary,
    product,
    storeCurrency,
    type CommerceDatabase,
} from "@edgecart/commerce";
import { Hono } from "hono";
import { and, count, eq, gte, isNull, lt, ne, sql, sum } from "drizzle-orm";

const router = new Hono<HonoRuntimeContext>();

const RANGE_DAYS = 30;
const SERIES_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

function trend(current: number, previous: number): number {
    if (previous === 0) {
        return current === 0 ? 0 : 100;
    }
    return Math.round(((current - previous) / previous) * 1000) / 10;
}

async function storeCurrencyCode(
    db: CommerceDatabase,
    storeId: string
): Promise<string> {
    const [row] = await db
        .select({ code: storeCurrency.currencyCode })
        .from(storeCurrency)
        .where(
            and(
                eq(storeCurrency.storeId, storeId),
                eq(storeCurrency.isDefault, true)
            )
        )
        .limit(1);
    if (row) {
        return row.code;
    }
    const [fallback] = await db
        .select({ code: storeCurrency.currencyCode })
        .from(storeCurrency)
        .where(eq(storeCurrency.storeId, storeId))
        .limit(1);
    return fallback?.code ?? "usd";
}

async function aggregateOrders(
    db: CommerceDatabase,
    storeId: string,
    currencyCode: string,
    range: { start?: Date; end?: Date } = {}
): Promise<{ orders: number; revenue: number }> {
    // Orders are counted regardless of currency; only the revenue sum is
    // restricted to the store's default currency so it never mixes amounts.
    const conditions = [
        eq(order.storeId, storeId),
        isNull(order.deletedAt),
        ne(order.status, "canceled"),
    ];
    if (range.start) {
        conditions.push(gte(order.createdAt, range.start));
    }
    if (range.end) {
        conditions.push(lt(order.createdAt, range.end));
    }

    const [row] = await db
        .select({
            orders: count(),
            revenue: sum(
                sql`case when ${order.currencyCode} = ${currencyCode} then coalesce(json_extract(${orderSummary.totals}, '$.total'), 0) else 0 end`
            ),
        })
        .from(order)
        .leftJoin(
            orderSummary,
            and(
                eq(orderSummary.orderId, order.id),
                eq(orderSummary.version, order.version)
            )
        )
        .where(and(...conditions));

    return {
        orders: Number(row?.orders ?? 0),
        revenue: Number(row?.revenue ?? 0),
    };
}

router.get(
    "/dashboard",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const db = c.get("db");
        const storeId = c.get("storeId")!;
        const now = new Date();
        const rangeStart = new Date(now.getTime() - RANGE_DAYS * DAY_MS);
        const previousStart = new Date(
            rangeStart.getTime() - RANGE_DAYS * DAY_MS
        );

        const currencyCode = await storeCurrencyCode(db, storeId);

        const [current, previous, customersTotal, customersNew, productsRow] =
            await Promise.all([
                aggregateOrders(db, storeId, currencyCode, {
                    start: rangeStart,
                }),
                aggregateOrders(db, storeId, currencyCode, {
                    start: previousStart,
                    end: rangeStart,
                }),
                db
                    .select({ value: count() })
                    .from(customer)
                    .where(
                        and(
                            eq(customer.storeId, storeId),
                            isNull(customer.deletedAt)
                        )
                    ),
                db
                    .select({ value: count() })
                    .from(customer)
                    .where(
                        and(
                            eq(customer.storeId, storeId),
                            isNull(customer.deletedAt),
                            gte(customer.createdAt, rangeStart)
                        )
                    ),
                db
                    .select({
                        total: count(),
                        published: sum(
                            sql`case when ${product.status} = 'published' then 1 else 0 end`
                        ),
                    })
                    .from(product)
                    .where(
                        and(
                            eq(product.storeId, storeId),
                            isNull(product.deletedAt)
                        )
                    ),
            ]);

        // Series buckets are whole UTC days, so the window must start at
        // midnight rather than at the current time of day.
        const todayStart = Date.UTC(
            now.getUTCFullYear(),
            now.getUTCMonth(),
            now.getUTCDate()
        );
        const seriesStart = new Date(
            todayStart - (SERIES_DAYS - 1) * DAY_MS
        );
        const seriesRows = await db
            .select({
                day: sql<string>`date(${order.createdAt} / 1000, 'unixepoch')`,
                revenue: sum(
                    sql`case when ${order.currencyCode} = ${currencyCode} then coalesce(json_extract(${orderSummary.totals}, '$.total'), 0) else 0 end`
                ),
                orders: count(),
            })
            .from(order)
            .leftJoin(
                orderSummary,
                and(
                    eq(orderSummary.orderId, order.id),
                    eq(orderSummary.version, order.version)
                )
            )
            .where(
                and(
                    eq(order.storeId, storeId),
                    isNull(order.deletedAt),
                    ne(order.status, "canceled"),
                    gte(order.createdAt, seriesStart)
                )
            )
            .groupBy(
                sql`date(${order.createdAt} / 1000, 'unixepoch')`
            );

        const byDay = new Map(
            seriesRows.map((row) => [
                row.day,
                {
                    revenue: Number(row.revenue ?? 0),
                    orders: Number(row.orders ?? 0),
                },
            ])
        );
        const series: {
            date: string;
            revenue: number;
            orders: number;
        }[] = [];
        for (let index = SERIES_DAYS - 1; index >= 0; index -= 1) {
            const date = new Date(todayStart - index * DAY_MS)
                .toISOString()
                .slice(0, 10);
            const entry = byDay.get(date);
            series.push({
                date,
                revenue: entry?.revenue ?? 0,
                orders: entry?.orders ?? 0,
            });
        }

        const recent = await listOrdersForStore(
            db,
            storeId,
            { limit: 5, offset: 0 },
            {}
        );

        return c.json({
            currency_code: currencyCode,
            range_days: RANGE_DAYS,
            orders: {
                current: current.orders,
                previous: previous.orders,
                trend: trend(current.orders, previous.orders),
            },
            revenue: {
                current: current.revenue,
                previous: previous.revenue,
                trend: trend(current.revenue, previous.revenue),
            },
            customers: {
                total: Number(customersTotal[0]?.value ?? 0),
                new_in_range: Number(customersNew[0]?.value ?? 0),
            },
            products: {
                total: Number(productsRow[0]?.total ?? 0),
                published: Number(productsRow[0]?.published ?? 0),
            },
            series,
            recent_orders: recent.orders,
        });
    }
);

export { router };
