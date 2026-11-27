/**
 * ISO 4217 minor-unit exponents for the currencies this platform supports.
 *
 * Most currencies use two decimal digits, but payments must never assume it:
 * JPY has none and KWD has three. This module is dependency-free so both the
 * server (totals, Stripe amounts) and the browser bundle can share one table
 * instead of maintaining parallel copies.
 */

const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

const THREE_DECIMAL_CURRENCIES = new Set([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);

/** Number of minor-unit digits for `currencyCode` (2 when unknown). */
export function currencyDecimalDigits(currencyCode: string): number {
  const code = currencyCode.toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
}
