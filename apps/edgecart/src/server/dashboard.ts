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

interface CurrencyTotals {
    orders: number;
    revenue: number;
}

interface PeriodAggregate {
    orders: number;
    byCurrency: Map<string, CurrencyTotals>;
}

function emptyTotals(): CurrencyTotals {
    return { orders: 0, revenue: 0 };
}

function normalizeCurrencyCode(code: string): string {
    return code.trim().toLowerCase();
}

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
        return normalizeCurrencyCode(row.code);
    }
    const [fallback] = await db
        .select({ code: storeCurrency.currencyCode })
        .from(storeCurrency)
        .where(eq(storeCurrency.storeId, storeId))
        .limit(1);
    return normalizeCurrencyCode(fallback?.code ?? "usd");
}

async function aggregateOrdersByCurrency(
    db: CommerceDatabase,
    storeId: string,
    range: { start?: Date; end?: Date } = {}
): Promise<PeriodAggregate> {
    // Orders are counted regardless of currency; revenue is grouped by the
    // order's own currency so amounts in different currencies never mix.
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

    const rows = await db
        .select({
            currencyCode: order.currencyCode,
            orders: count(),
            revenue: sum(
                sql`coalesce(json_extract(${orderSummary.totals}, '$.total'), 0)`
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
        .where(and(...conditions))
        .groupBy(order.currencyCode);

    const byCurrency = new Map<string, CurrencyTotals>();
    let orders = 0;
    for (const row of rows) {
        const currencyCode = normalizeCurrencyCode(row.currencyCode);
        const totals = byCurrency.get(currencyCode) ?? emptyTotals();
        const rowOrders = Number(row.orders ?? 0);
        totals.orders += rowOrders;
        totals.revenue += Number(row.revenue ?? 0);
        byCurrency.set(currencyCode, totals);
        orders += rowOrders;
    }

    return { orders, byCurrency };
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
                aggregateOrdersByCurrency(db, storeId, {
                    start: rangeStart,
                }),
                aggregateOrdersByCurrency(db, storeId, {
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
                currencyCode: order.currencyCode,
                revenue: sum(
                    sql`coalesce(json_extract(${orderSummary.totals}, '$.total'), 0)`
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
                sql`date(${order.createdAt} / 1000, 'unixepoch')`,
                order.currencyCode
            );

        const dates: string[] = [];
        for (let index = SERIES_DAYS - 1; index >= 0; index -= 1) {
            dates.push(
                new Date(todayStart - index * DAY_MS)
                    .toISOString()
                    .slice(0, 10)
            );
        }

        const seriesByCurrency = new Map<
            string,
            Map<string, CurrencyTotals>
        >();
        const dailyOrders = new Map<string, number>();
        for (const row of seriesRows) {
            const currencyCodeForRow = normalizeCurrencyCode(row.currencyCode);
            const dayTotals = seriesByCurrency.get(currencyCodeForRow) ?? new Map<
                string,
                CurrencyTotals
            >();
            const rowOrders = Number(row.orders ?? 0);
            dayTotals.set(row.day, {
                orders: rowOrders,
                revenue: Number(row.revenue ?? 0),
            });
            seriesByCurrency.set(currencyCodeForRow, dayTotals);
            dailyOrders.set(
                row.day,
                (dailyOrders.get(row.day) ?? 0) + rowOrders
            );
        }

        const seriesForCurrency = (code: string) => {
            const days = seriesByCurrency.get(code);
            return dates.map((date) => ({
                date,
                revenue: days?.get(date)?.revenue ?? 0,
                orders: days?.get(date)?.orders ?? 0,
            }));
        };

        const currencyCodes = new Set<string>([
            currencyCode,
            ...current.byCurrency.keys(),
            ...previous.byCurrency.keys(),
        ]);
        const orderedCurrencyCodes = [
            currencyCode,
            ...[...currencyCodes]
                .filter((code) => code !== currencyCode)
                .sort(),
        ];
        const revenueByCurrency = orderedCurrencyCodes.map((code) => {
            const currentTotals = current.byCurrency.get(code) ?? emptyTotals();
            const previousTotals =
                previous.byCurrency.get(code) ?? emptyTotals();
            return {
                currencyCode: code,
                orders: {
                    current: currentTotals.orders,
                    previous: previousTotals.orders,
                    trend: trend(currentTotals.orders, previousTotals.orders),
                },
                revenue: {
                    current: currentTotals.revenue,
                    previous: previousTotals.revenue,
                    trend: trend(currentTotals.revenue, previousTotals.revenue),
                },
                series: seriesForCurrency(code),
            };
        });
        // The default currency is always first, even with no activity.
        const primary = revenueByCurrency[0]!;

        const series = dates.map((date, index) => ({
            date,
            revenue: primary.series[index]?.revenue ?? 0,
            orders: dailyOrders.get(date) ?? 0,
        }));

        const recent = await listOrdersForStore(
            db,
            storeId,
            { limit: 5, offset: 0 },
            {}
        );

        return c.json({
            currencyCode: currencyCode,
            rangeDays: RANGE_DAYS,
            orders: {
                current: current.orders,
                previous: previous.orders,
                trend: trend(current.orders, previous.orders),
            },
            revenue: primary.revenue,
            revenueByCurrency,
            customers: {
                total: Number(customersTotal[0]?.value ?? 0),
                newInRange: Number(customersNew[0]?.value ?? 0),
            },
            products: {
                total: Number(productsRow[0]?.total ?? 0),
                published: Number(productsRow[0]?.published ?? 0),
            },
            series,
            recentOrders: recent.orders,
        });
    }
);

export { router };
