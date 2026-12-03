import type { InferSelectModel } from "drizzle-orm";
import type { currency } from "../schemas/currency";

export type CurrencyRow = InferSelectModel<typeof currency>;

export interface CurrencyDTO {
  code: string;
  symbol: string;
  symbol_native: string;
  name: string;
  decimal_digits: number;
  rounding: number;
}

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
