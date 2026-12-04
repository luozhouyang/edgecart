import type { Metadata } from "../common/metadata";

export interface CustomerGroupDTO {
  id: string;
  name: string;
  metadata: Metadata;
  customersCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerAddressDTO {
  id: string;
  customerId: string;
  addressName: string | null;
  isDefaultShipping: boolean;
  isDefaultBilling: boolean;
  company: string | null;
  firstName: string | null;
  lastName: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  countryCode: string | null;
  province: string | null;
  postalCode: string | null;
  phone: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerDTO {
  id: string;
  companyName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  hasAccount: boolean;
  createdBy: string | null;
  authUserId: string | null;
  metadata: Metadata;
  addresses: CustomerAddressDTO[];
  createdAt: string;
  updatedAt: string;
}
