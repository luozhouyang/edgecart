import type { InferSelectModel } from "drizzle-orm";
import type { CurrencyDTO } from "@edgecart/contract";
import type { currency } from "../schemas/currency";

export type CurrencyRow = InferSelectModel<typeof currency>;

export function toCurrencyDTO(row: CurrencyRow): CurrencyDTO {
  return {
    code: row.code,
    symbol: row.symbol,
    symbolNative: row.symbolNative,
    name: row.name,
    decimalDigits: row.decimalDigits,
    rounding: row.rounding,
  };
}
