import type { InferSelectModel } from "drizzle-orm";
import type {
  CustomerAddressDTO,
  CustomerDTO,
  CustomerGroupDTO,
} from "@edgecart/contract";
import type {
  customer,
  customerAddress,
  customerGroup,
  customerGroupCustomer,
} from "../schemas/customer";

export type CustomerRow = InferSelectModel<typeof customer>;
export type CustomerAddressRow = InferSelectModel<typeof customerAddress>;
export type CustomerGroupRow = InferSelectModel<typeof customerGroup>;
export type CustomerGroupCustomerRow = InferSelectModel<
  typeof customerGroupCustomer
>;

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
