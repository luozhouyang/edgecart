import type { Metadata } from "../common/metadata";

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
