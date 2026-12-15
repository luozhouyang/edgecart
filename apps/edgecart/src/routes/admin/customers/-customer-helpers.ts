import type {
  CustomerAddressDTO,
  CustomerAddressRequest,
  CustomerDTO,
} from "@edgecart/contract";

export const CUSTOMER_PAGE_SIZE = 20;
export const CUSTOMER_GROUP_PAGE_SIZE = 20;
export const GROUP_MEMBER_PICKER_PAGE_SIZE = 10;

export interface CustomerAddressDraft {
  addressName: string;
  firstName: string;
  lastName: string;
  company: string;
  address1: string;
  address2: string;
  city: string;
  province: string;
  postalCode: string;
  countryCode: string;
  phone: string;
  isDefaultShipping: boolean;
  isDefaultBilling: boolean;
}

export type CustomerAddressField = Exclude<
  keyof CustomerAddressDraft,
  "isDefaultShipping" | "isDefaultBilling"
>;

export type CustomerAddressErrors = Partial<
  Record<CustomerAddressField, string>
>;

const ADDRESS_FIELD_CONFIG: ReadonlyArray<{
  field: CustomerAddressField;
  label: string;
  maxLength: number;
  required?: boolean;
}> = [
  { field: "addressName", label: "Address label", maxLength: 200 },
  { field: "firstName", label: "First name", maxLength: 100, required: true },
  { field: "lastName", label: "Last name", maxLength: 100, required: true },
  { field: "company", label: "Company", maxLength: 200 },
  { field: "address1", label: "Address line 1", maxLength: 500, required: true },
  { field: "address2", label: "Address line 2", maxLength: 500 },
  { field: "city", label: "City", maxLength: 100, required: true },
  { field: "province", label: "Province / state", maxLength: 100 },
  { field: "postalCode", label: "Postal code", maxLength: 32 },
  {
    field: "countryCode",
    label: "Country code",
    maxLength: 2,
    required: true,
  },
  { field: "phone", label: "Phone", maxLength: 32 },
];

export const CUSTOMER_ADDRESS_FIELD_CONFIG = ADDRESS_FIELD_CONFIG;

export function emptyCustomerAddressDraft(): CustomerAddressDraft {
  return {
    addressName: "",
    firstName: "",
    lastName: "",
    company: "",
    address1: "",
    address2: "",
    city: "",
    province: "",
    postalCode: "",
    countryCode: "",
    phone: "",
    isDefaultShipping: false,
    isDefaultBilling: false,
  };
}

export function customerAddressToDraft(
  address: CustomerAddressDTO | null | undefined
): CustomerAddressDraft {
  if (!address) {
    return emptyCustomerAddressDraft();
  }
  return {
    addressName: address.addressName ?? "",
    firstName: address.firstName ?? "",
    lastName: address.lastName ?? "",
    company: address.company ?? "",
    address1: address.address1 ?? "",
    address2: address.address2 ?? "",
    city: address.city ?? "",
    province: address.province ?? "",
    postalCode: address.postalCode ?? "",
    countryCode: address.countryCode ?? "",
    phone: address.phone ?? "",
    isDefaultShipping: address.isDefaultShipping,
    isDefaultBilling: address.isDefaultBilling,
  };
}

/**
 * Validates the admin address form against the customer address API limits.
 * Values are trimmed before checking, matching the request schema transform.
 */
export function validateCustomerAddressDraft(
  draft: CustomerAddressDraft
): CustomerAddressErrors {
  const errors: CustomerAddressErrors = {};

  for (const { field, label, maxLength, required } of ADDRESS_FIELD_CONFIG) {
    const value = draft[field].trim();
    if (required && !value) {
      errors[field] = `${label} is required.`;
      continue;
    }
    if (value.length > maxLength) {
      errors[field] = `${label} must be ${maxLength} characters or fewer.`;
    }
  }

  const countryCode = draft.countryCode.trim();
  if (
    countryCode &&
    !errors.countryCode &&
    !/^[A-Za-z]{2}$/.test(countryCode)
  ) {
    errors.countryCode = "Use a two-letter country code, such as US.";
  }

  const phone = draft.phone.trim();
  if (
    phone &&
    !errors.phone &&
    !/^[0-9+().\-\s]{3,32}$/.test(phone)
  ) {
    errors.phone =
      "Use 3–32 digits with optional spaces, +, -, dots or parentheses.";
  }

  return errors;
}

function nullableTrimmed(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function buildCustomerAddressPayload(
  draft: CustomerAddressDraft
): CustomerAddressRequest {
  const countryCode = nullableTrimmed(draft.countryCode);
  return {
    addressName: nullableTrimmed(draft.addressName),
    isDefaultShipping: draft.isDefaultShipping,
    isDefaultBilling: draft.isDefaultBilling,
    company: nullableTrimmed(draft.company),
    firstName: nullableTrimmed(draft.firstName),
    lastName: nullableTrimmed(draft.lastName),
    address1: nullableTrimmed(draft.address1),
    address2: nullableTrimmed(draft.address2),
    city: nullableTrimmed(draft.city),
    province: nullableTrimmed(draft.province),
    postalCode: nullableTrimmed(draft.postalCode),
    countryCode: countryCode ? countryCode.toUpperCase() : null,
    phone: nullableTrimmed(draft.phone),
  };
}

export function formatCustomerAddressLabel(
  address: CustomerAddressDTO,
  index: number
): string {
  const name = address.addressName ?? `Address ${index + 1}`;
  const location = [
    address.address1,
    address.city,
    address.province,
    address.postalCode,
    address.countryCode?.toUpperCase(),
  ]
    .filter(Boolean)
    .join(", ");

  return location ? `${name} — ${location}` : name;
}

export function findDefaultAddressId(
  addresses: CustomerAddressDTO[],
  kind: "shipping" | "billing"
): string {
  return (
    addresses.find((address) =>
      kind === "shipping"
        ? address.isDefaultShipping
        : address.isDefaultBilling
    )?.id ?? ""
  );
}

export function customerDisplayName(
  customer: Pick<CustomerDTO, "firstName" | "lastName" | "email" | "id">
): string {
  const name = [customer.firstName, customer.lastName]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || customer.email || customer.id;
}

export interface ListPageInfo {
  count: number;
  offset: number;
  limit: number;
  start: number;
  end: number;
  hasPrevious: boolean;
  hasNext: boolean;
}

/** Keeps an offset inside the last page for the current result count. */
export function clampListOffset(
  offset: number,
  limit: number,
  count: number
): number {
  const safeLimit = Math.max(1, limit);
  if (count <= 0) {
    return 0;
  }
  const lastPageOffset = Math.floor((count - 1) / safeLimit) * safeLimit;
  return Math.max(0, Math.min(offset, lastPageOffset));
}

export function listPageInfo(
  offset: number,
  limit: number,
  count: number
): ListPageInfo {
  const safeCount = Math.max(0, count);
  const safeLimit = Math.max(1, limit);
  const safeOffset = clampListOffset(offset, safeLimit, safeCount);
  return {
    count: safeCount,
    offset: safeOffset,
    limit: safeLimit,
    start: safeCount === 0 ? 0 : safeOffset + 1,
    end: Math.min(safeOffset + safeLimit, safeCount),
    hasPrevious: safeOffset > 0,
    hasNext: safeOffset + safeLimit < safeCount,
  };
}
