import { and, asc, count, desc, eq, like, or } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { ListParams } from "../common/pagination";
import { CommerceError } from "../common/errors";
import type { CommerceDatabase } from "../db";
import { toCurrencyDTO } from "../dto/currency";
import type { CurrencyDTO } from "@edgecart/contract";
import { currency } from "../schemas/currency";

export interface CurrencyListResult {
  currencies: CurrencyDTO[];
  count: number;
}

export async function listCurrencies(
  db: CommerceDatabase,
  params: ListParams
): Promise<CurrencyListResult> {
  const conditions: SQL[] = [];
  if (params.q) {
    const pattern = `%${params.q}%`;
    const filter = or(
      like(currency.code, pattern),
      like(currency.name, pattern)
    );
    if (filter) {
      conditions.push(filter);
    }
  }

  const whereClause = conditions.length ? and(...conditions) : undefined;

  const [{ value }] = await db
    .select({ value: count() })
    .from(currency)
    .where(whereClause);

  const orderColumn =
    params.order?.field === "name"
      ? currency.name
      : currency.code;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(currency)
    .where(whereClause)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    currencies: rows.map(toCurrencyDTO),
    count: Number(value),
  };
}

export async function assertCurrencyExists(
  db: CommerceDatabase,
  code: string
): Promise<string> {
  const normalized = code.toLowerCase();
  const [row] = await db
    .select({ code: currency.code })
    .from(currency)
    .where(eq(currency.code, normalized))
    .limit(1);

  if (!row) {
    throw new CommerceError(
      "invalid_data",
      `Unsupported currency: ${normalized}`
    );
  }

  return normalized;
}
