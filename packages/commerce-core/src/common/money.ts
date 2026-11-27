import Decimal from "decimal.js";

/**
 * Money is stored and transported as integer minor units.
 *
 * USD $20.50 -> 2050
 * JPY ¥2050  -> 2050
 *
 * The database column is `bigint`; `number` is safe for commerce amounts well
 * below Number.MAX_SAFE_INTEGER. If that ever stops being true, switch the
 * transport to `bigint`/string at the API boundary.
 */
export type Minor = number;

export function toMinor(amount: string | number, decimalDigits: number): Minor {
  return new Decimal(amount)
    .times(new Decimal(10).pow(decimalDigits))
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

export function fromMinor(minor: Minor, decimalDigits: number): string {
  return new Decimal(minor)
    .div(new Decimal(10).pow(decimalDigits))
    .toFixed(decimalDigits);
}

/**
 * Used after tax/discount percentage math. Always round explicitly before
 * mixing the result into integer totals.
 */
export function roundMinor(value: Decimal | string | number): Minor {
  return new Decimal(value)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

export function multiplyMinor(
  minor: Minor,
  multiplier: Decimal | string | number
): Minor {
  return roundMinor(new Decimal(minor).times(multiplier));
}

export function assertSafeMinor(value: Minor): Minor {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Money amount is not a safe integer: ${value}`);
  }
  return value;
}
