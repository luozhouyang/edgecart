import type { AdminCustomerGroupsResource, AdminCustomersResource, CreateCustomerGroupRequest, CreateCustomerRequest, CustomerAddressRequest, DeletedResponse, UpdateCustomerGroupMembersRequest, UpdateCustomerGroupRequest, UpdateCustomerRequest, CustomerEntityResponse, CustomerListResponse, CustomerGroupListResponse, CustomerGroupEntityResponse, CustomerAddressEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createCustomersResource(
  request: AdminRequest
): AdminCustomersResource {
  return {
    async list(query) {
      return await request<CustomerListResponse>(
        withQuery("/customers", {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
          email: query?.email,
        })
      );
    },

    async get(id: string) {
      const body = await request<CustomerEntityResponse>(
        `/customers/${segment(id)}`
      );
      return body.customer;
    },

    async create(input: CreateCustomerRequest) {
      const body = await request<CustomerEntityResponse>(
        "/customers",
        { method: "POST", body: input }
      );
      return body.customer;
    },

    async update(id: string, input: UpdateCustomerRequest) {
      const body = await request<CustomerEntityResponse>(
        `/customers/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.customer;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/customers/${segment(id)}`, {
        method: "DELETE",
      });
    },

    addresses: {
      async create(customerId: string, input: CustomerAddressRequest) {
        const body = await request<CustomerAddressEntityResponse>(
          `/customers/${segment(customerId)}/addresses`,
          { method: "POST", body: input }
        );
        return body.address;
      },

      async get(customerId: string, addressId: string) {
        const body = await request<CustomerAddressEntityResponse>(
          `/customers/${segment(customerId)}/addresses/${segment(addressId)}`
        );
        return body.address;
      },

      async update(
        customerId: string,
        addressId: string,
        input: CustomerAddressRequest
      ) {
        const body = await request<CustomerAddressEntityResponse>(
          `/customers/${segment(customerId)}/addresses/${segment(addressId)}`,
          { method: "POST", body: input }
        );
        return body.address;
      },

      async delete(customerId: string, addressId: string) {
        return await request<DeletedResponse>(
          `/customers/${segment(customerId)}/addresses/${segment(addressId)}`,
          { method: "DELETE" }
        );
      },
    },
  };
}

export function createCustomerGroupsResource(
  request: AdminRequest
): AdminCustomerGroupsResource {
  const base = "/customer-groups";

  return {
    async list(query) {
      return await request<CustomerGroupListResponse>(
        withQuery(base, {
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
          fields: query?.fields,
        })
      );
    },

    async get(id: string) {
      const body = await request<CustomerGroupEntityResponse>(
        `${base}/${segment(id)}`
      );
      return body.customer_group;
    },

    async create(input: CreateCustomerGroupRequest) {
      const body = await request<CustomerGroupEntityResponse>(
        base,
        { method: "POST", body: input }
      );
      return body.customer_group;
    },

    async update(id: string, input: UpdateCustomerGroupRequest) {
      const body = await request<CustomerGroupEntityResponse>(
        `${base}/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.customer_group;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`${base}/${segment(id)}`, {
        method: "DELETE",
      });
    },

    members: {
      async list(groupId: string) {
        return await request<{ customer_ids: string[]; count: number }>(
          `${base}/${segment(groupId)}/customers`
        );
      },

      async add(groupId: string, input: UpdateCustomerGroupMembersRequest) {
        const body = await request<
          CustomerGroupEntityResponse
        >(`${base}/${segment(groupId)}/customers`, {
          method: "POST",
          body: input,
        });
        return body.customer_group;
      },
    },
  };
}
