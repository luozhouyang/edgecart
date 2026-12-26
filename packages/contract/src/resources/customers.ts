import type { DeletedResponse, ListResponse } from "../common/pagination";
import type {
  CreateCustomerSegmentRequest,
  CustomerAddressDTO,
  CustomerDTO,
  CustomerGroupDTO,
  CustomerSegmentDTO,
  CustomerSegmentMembersResult,
  CustomerSegmentPreviewDTO,
  CustomerSegmentRules,
  UpdateCustomerSegmentRequest,
} from "../dto/customer";
import type {
  CreateCustomerGroupRequest,
  CreateCustomerRequest,
  CustomerAddressRequest,
  UpdateCustomerGroupMembersRequest,
  UpdateCustomerGroupRequest,
  UpdateCustomerRequest,
} from "../dto/sales-requests";
import type { AdminListQuery } from "./common";

export interface CustomerListQuery extends AdminListQuery {
  email?: string;
}

export interface AdminCustomerAddressesResource {
  create(
    customerId: string,
    input: CustomerAddressRequest
  ): Promise<CustomerAddressDTO>;
  get(customerId: string, addressId: string): Promise<CustomerAddressDTO>;
  update(
    customerId: string,
    addressId: string,
    input: CustomerAddressRequest
  ): Promise<CustomerAddressDTO>;
  delete(customerId: string, addressId: string): Promise<DeletedResponse>;
}

export interface CustomerStatsRebuildResult {
  /** Customer rows materialized for the store. */
  customers: number;
  /** Orders counted across those rows. */
  orders: number;
}

export interface AdminCustomerStatsResource {
  /** Recomputes all materialized customer stats for the current store. */
  rebuild(): Promise<CustomerStatsRebuildResult>;
}

export interface AdminCustomersResource {
  list(
    query?: CustomerListQuery
  ): Promise<ListResponse<"customers", CustomerDTO>>;
  create(input: CreateCustomerRequest): Promise<CustomerDTO>;
  get(id: string): Promise<CustomerDTO>;
  update(id: string, input: UpdateCustomerRequest): Promise<CustomerDTO>;
  delete(id: string): Promise<DeletedResponse>;
  /** Static customer groups this customer belongs to. */
  groups(id: string): Promise<CustomerGroupDTO[]>;
  /** Dynamic segments whose rules currently match this customer. */
  segments(id: string): Promise<CustomerSegmentDTO[]>;
  addresses: AdminCustomerAddressesResource;
}

export interface AdminCustomerGroupMembersResource {
  list(
    groupId: string
  ): Promise<{ customerIds: string[]; count: number }>;
  add(
    groupId: string,
    input: UpdateCustomerGroupMembersRequest
  ): Promise<CustomerGroupDTO>;
  remove(
    groupId: string,
    customerIds: string[]
  ): Promise<CustomerGroupDTO>;
}

export interface AdminCustomerGroupsResource {
  list(
    query?: AdminListQuery
  ): Promise<ListResponse<"customerGroups", CustomerGroupDTO>>;
  create(input: CreateCustomerGroupRequest): Promise<CustomerGroupDTO>;
  get(id: string): Promise<CustomerGroupDTO>;
  update(id: string, input: UpdateCustomerGroupRequest): Promise<CustomerGroupDTO>;
  delete(id: string): Promise<DeletedResponse>;
  members: AdminCustomerGroupMembersResource;
}

export interface CustomerSegmentMembersQuery {
  limit?: number;
  offset?: number;
}

export interface AdminCustomerSegmentMembersResource {
  list(
    segmentId: string,
    query?: CustomerSegmentMembersQuery
  ): Promise<CustomerSegmentMembersResult>;
}

export interface AdminCustomerSegmentsResource {
  list(
    query?: AdminListQuery
  ): Promise<ListResponse<"customerSegments", CustomerSegmentDTO>>;
  get(id: string): Promise<CustomerSegmentDTO>;
  create(input: CreateCustomerSegmentRequest): Promise<CustomerSegmentDTO>;
  update(
    id: string,
    input: UpdateCustomerSegmentRequest
  ): Promise<CustomerSegmentDTO>;
  delete(id: string): Promise<DeletedResponse>;
  preview(rules: CustomerSegmentRules): Promise<CustomerSegmentPreviewDTO>;
  members: AdminCustomerSegmentMembersResource;
}
