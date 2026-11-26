/**
 * Amounts cross the API as integer minor units (`2050` = USD 20.50). The
 * decimal exponent depends on the currency: most currencies use 2 digits,
 * some use 0, and a handful use 3.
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

export function currencyDecimals(currencyCode: string): number {
  const code = currencyCode.toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(code)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(code)) return 3;
  return 2;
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
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: currencyCode.toUpperCase(),
    }).format(minorToMajor(amount, currencyCode));
  } catch {
    return `${minorToMajor(amount, currencyCode).toFixed(
      currencyDecimals(currencyCode)
    )} ${currencyCode.toUpperCase()}`;
  }
}
