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
    customerId: row.customerId,
    addressName: row.addressName ?? null,
    isDefaultShipping: row.isDefaultShipping,
    isDefaultBilling: row.isDefaultBilling,
    company: row.company ?? null,
    firstName: row.firstName ?? null,
    lastName: row.lastName ?? null,
    address1: row.address1 ?? null,
    address2: row.address2 ?? null,
    city: row.city ?? null,
    countryCode: row.countryCode ?? null,
    province: row.province ?? null,
    postalCode: row.postalCode ?? null,
    phone: row.phone ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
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
    customersCount: customersCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCustomerDTO(
  row: CustomerRow,
  addresses: CustomerAddressRow[] = []
): CustomerDTO {
  return {
    id: row.id,
    companyName: row.companyName ?? null,
    firstName: row.firstName ?? null,
    lastName: row.lastName ?? null,
    email: row.email ?? null,
    phone: row.phone ?? null,
    hasAccount: row.hasAccount,
    createdBy: row.createdBy ?? null,
    authUserId: row.authUserId ?? null,
    metadata: row.metadata ?? {},
    addresses: addresses.map(toCustomerAddressDTO),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
