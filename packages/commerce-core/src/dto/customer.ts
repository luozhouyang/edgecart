import type { InferSelectModel } from "drizzle-orm";
import type {
  customer,
  customerAddress,
  customerGroup,
  customerGroupCustomer,
} from "../schemas/customer";
import type { Metadata } from "../common/metadata";

export type CustomerRow = InferSelectModel<typeof customer>;
export type CustomerAddressRow = InferSelectModel<typeof customerAddress>;
export type CustomerGroupRow = InferSelectModel<typeof customerGroup>;
export type CustomerGroupCustomerRow = InferSelectModel<
  typeof customerGroupCustomer
>;

export interface CustomerGroupDTO {
  id: string;
  name: string;
  metadata: Metadata;
  customers_count: number;
  created_at: string;
  updated_at: string;
}

export interface CustomerAddressDTO {
  id: string;
  customer_id: string;
  address_name: string | null;
  is_default_shipping: boolean;
  is_default_billing: boolean;
  company: string | null;
  first_name: string | null;
  last_name: string | null;
  address_1: string | null;
  address_2: string | null;
  city: string | null;
  country_code: string | null;
  province: string | null;
  postal_code: string | null;
  phone: string | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface CustomerDTO {
  id: string;
  company_name: string | null;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  has_account: boolean;
  created_by: string | null;
  auth_user_id: string | null;
  metadata: Metadata;
  addresses: CustomerAddressDTO[];
  created_at: string;
  updated_at: string;
}

export function toCustomerAddressDTO(
  row: CustomerAddressRow
): CustomerAddressDTO {
  return {
    id: row.id,
    customer_id: row.customerId,
    address_name: row.addressName ?? null,
    is_default_shipping: row.isDefaultShipping,
    is_default_billing: row.isDefaultBilling,
    company: row.company ?? null,
    first_name: row.firstName ?? null,
    last_name: row.lastName ?? null,
    address_1: row.address1 ?? null,
    address_2: row.address2 ?? null,
    city: row.city ?? null,
    country_code: row.countryCode ?? null,
    province: row.province ?? null,
    postal_code: row.postalCode ?? null,
    phone: row.phone ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toCustomerGroupDTO(
  row: CustomerGroupRow,
  customersCount = 0
): CustomerGroupDTO {
  return {
    id: row.id,
    name: row.name,
    metadata: row.metadata ?? {},
    customers_count: customersCount,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toCustomerDTO(
  row: CustomerRow,
  addresses: CustomerAddressRow[] = []
): CustomerDTO {
  return {
    id: row.id,
    company_name: row.companyName ?? null,
    first_name: row.firstName ?? null,
    last_name: row.lastName ?? null,
    email: row.email ?? null,
    phone: row.phone ?? null,
    has_account: row.hasAccount,
    created_by: row.createdBy ?? null,
    auth_user_id: row.authUserId ?? null,
    metadata: row.metadata ?? {},
    addresses: addresses.map(toCustomerAddressDTO),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
