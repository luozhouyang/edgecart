import { currencyDecimalDigits } from "@edgecart/commerce/currency";

/**
 * Amounts cross the API as integer minor units (`2050` = USD 20.50). The
 * decimal exponent depends on the currency: most currencies use 2 digits,
 * some use 0, and a handful use 3. The table lives in `@edgecart/commerce` so
 * the server, email rendering, and this module cannot drift apart.
 */
export function currencyDecimals(currencyCode: string): number {
  return currencyDecimalDigits(currencyCode);
}

/** Minor units -> major-unit value, used before Intl formatting. */
export function minorToMajor(
  amount: number,
  currencyCode: string
): number {
  return amount / 10 ** currencyDecimals(currencyCode);
}

/** Major-unit input value -> minor units, rounded to the currency exponent. */
export function majorToMinor(
  amount: string | number,
  currencyCode: string
): number {
  const value = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(value)) {
    return Number.NaN;
  }
  return Math.round(value * 10 ** currencyDecimals(currencyCode));
}

export function formatMoney(
  amount: number,
  currencyCode: string,
  locale?: string
): string {
  try {
    return new Intl.NumberFormat(locale ?? "en-US", {
      style: "currency",
      currency: currencyCode.toUpperCase(),
    }).format(minorToMajor(amount, currencyCode));
  } catch {
    return `${minorToMajor(amount, currencyCode).toFixed(
      currencyDecimals(currencyCode)
    )} ${currencyCode.toUpperCase()}`;
  }
}
