import type { InferSelectModel } from "drizzle-orm";
import type { CurrencyDTO } from "@edgecart/contract";
import type { currency } from "../schemas/currency";

export type CurrencyRow = InferSelectModel<typeof currency>;

export function toCurrencyDTO(row: CurrencyRow): CurrencyDTO {
  return {
    code: row.code,
    symbol: row.symbol,
    symbol_native: row.symbolNative,
    name: row.name,
    decimal_digits: row.decimalDigits,
    rounding: row.rounding,
  };
}
