import { CommerceError } from "@edgecart/commerce-core";

/**
 * Runtime guard for raw request bodies. Request interfaces describe the shape
 * a parser reads, but callers hand us untrusted JSON, so every parser still
 * rejects non-object input before reading fields. Matches the previous
 * `expectObject` behavior: arrays and null are rejected, not coerced.
 */
export function assertRequestObject(
  value: object | null | undefined,
  field = "body"
): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CommerceError("invalid_data", `${field} must be an object`);
  }
}
