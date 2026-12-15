import type { Metadata } from "../common/metadata";
import type { ListResponse } from "../common/pagination";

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


export type CustomerSegmentRuleMatch = "all" | "any";

export type CustomerSegmentMetafieldField =
  `customer.metafield.${string}.${string}`;

export type CustomerSegmentRuleField =
  | "customer.email"
  | "customer.email_domain"
  | "customer.first_name"
  | "customer.last_name"
  | "customer.country"
  | "customer.created_at"
  | "customer.orders_count"
  | "customer.total_spent"
  | "customer.first_order_at"
  | "customer.last_order_at"
  | "customer.group_ids"
  | CustomerSegmentMetafieldField;

export type CustomerSegmentRuleOperator =
  | "eq"
  | "ne"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "nin"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "before"
  | "after"
  | "within_last_days"
  | "exists";

export interface CustomerSegmentRuleCondition {
  field: CustomerSegmentRuleField;
  operator: CustomerSegmentRuleOperator;
  /** Omitted for `exists`. Values are validated by field/metafield type. */
  value?: unknown;
}

/**
 * Rule groups compose with AND (all) or OR (any). Empty groups are rejected
 * by the compiler so a segment can never accidentally match every customer.
 */
export interface CustomerSegmentRuleGroup {
  match: CustomerSegmentRuleMatch;
  conditions: Array<CustomerSegmentRuleCondition | CustomerSegmentRuleGroup>;
}

export type CustomerSegmentRules = CustomerSegmentRuleGroup;

export interface CustomerSegmentDTO {
  id: string;
  name: string;
  description: string | null;
  rules: CustomerSegmentRules;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerSegmentPreviewCustomerDTO {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
}

export interface CustomerSegmentPreviewDTO {
  count: number;
  /** First 10 matching customers, newest first. */
  sample: CustomerSegmentPreviewCustomerDTO[];
}

export type CustomerSegmentMembersResult = ListResponse<
  "customers",
  CustomerDTO
>;

export interface CreateCustomerSegmentRequest {
  name: string;
  description?: string | null;
  rules: CustomerSegmentRules;
}

export interface UpdateCustomerSegmentRequest {
  name?: string;
  description?: string | null;
  rules?: CustomerSegmentRules;
}

