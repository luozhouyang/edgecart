import type { DeletedResponse, ListResponse } from "../common/pagination";
import type {
  CustomerAddressDTO,
  CustomerDTO,
  CustomerGroupDTO,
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

export interface AdminCustomersResource {
  list(
    query?: CustomerListQuery
  ): Promise<ListResponse<"customers", CustomerDTO>>;
  create(input: CreateCustomerRequest): Promise<CustomerDTO>;
  get(id: string): Promise<CustomerDTO>;
  update(id: string, input: UpdateCustomerRequest): Promise<CustomerDTO>;
  delete(id: string): Promise<DeletedResponse>;
  addresses: AdminCustomerAddressesResource;
}

export interface AdminCustomerGroupMembersResource {
  list(
    groupId: string
  ): Promise<{ customer_ids: string[]; count: number }>;
  add(
    groupId: string,
    input: UpdateCustomerGroupMembersRequest
  ): Promise<CustomerGroupDTO>;
}

export interface AdminCustomerGroupsResource {
  list(
    query?: AdminListQuery
  ): Promise<ListResponse<"customer_groups", CustomerGroupDTO>>;
  create(input: CreateCustomerGroupRequest): Promise<CustomerGroupDTO>;
  get(id: string): Promise<CustomerGroupDTO>;
  update(id: string, input: UpdateCustomerGroupRequest): Promise<CustomerGroupDTO>;
  delete(id: string): Promise<DeletedResponse>;
  members: AdminCustomerGroupMembersResource;
}
