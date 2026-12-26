import type { AdminCustomerGroupsResource, AdminCustomerSegmentsResource, AdminCustomerStatsResource, AdminCustomersResource, CreateCustomerGroupRequest, CreateCustomerRequest, CreateCustomerSegmentRequest, CustomerAddressRequest, CustomerGroupDTO, CustomerStatsRebuildResult, DeletedResponse, UpdateCustomerGroupMembersRequest, UpdateCustomerGroupRequest, UpdateCustomerRequest, UpdateCustomerSegmentRequest, CustomerEntityResponse, CustomerListResponse, CustomerGroupListResponse, CustomerGroupEntityResponse, CustomerAddressEntityResponse, CustomerSegmentEntityResponse, CustomerSegmentListResponse, CustomerSegmentMembersResult, CustomerSegmentPreviewDTO } from "@edgecart/contract";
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

    async groups(id: string) {
      const body = await request<{ customerGroups: CustomerGroupDTO[] }>(
        `/customers/${segment(id)}/groups`
      );
      return body.customerGroups;
    },

    async segments(id: string) {
      const body = await request<{
        customerSegments: import("@edgecart/contract").CustomerSegmentDTO[];
      }>(`/customers/${segment(id)}/segments`);
      return body.customerSegments;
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

export function createCustomerStatsResource(
  request: AdminRequest
): AdminCustomerStatsResource {
  return {
    async rebuild() {
      return await request<CustomerStatsRebuildResult>(
        "/customer-stats/rebuild",
        { method: "POST" }
      );
    },
  };
}

export function createCustomerSegmentsResource(
  request: AdminRequest
): AdminCustomerSegmentsResource {
  const base = "/customer-segments";

  return {
    async list(query) {
      return await request<CustomerSegmentListResponse>(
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
      const body = await request<CustomerSegmentEntityResponse>(
        `${base}/${segment(id)}`
      );
      return body.customerSegment;
    },

    async create(input: CreateCustomerSegmentRequest) {
      const body = await request<CustomerSegmentEntityResponse>(base, {
        method: "POST",
        body: input,
      });
      return body.customerSegment;
    },

    async update(id: string, input: UpdateCustomerSegmentRequest) {
      const body = await request<CustomerSegmentEntityResponse>(
        `${base}/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.customerSegment;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`${base}/${segment(id)}`, {
        method: "DELETE",
      });
    },

    async preview(rules) {
      return await request<CustomerSegmentPreviewDTO>(`${base}/preview`, {
        method: "POST",
        body: { rules },
      });
    },

    members: {
      async list(segmentId, query) {
        return await request<CustomerSegmentMembersResult>(
          withQuery(`${base}/${segment(segmentId)}/customers`, {
            limit: query?.limit,
            offset: query?.offset,
          })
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
      return body.customerGroup;
    },

    async create(input: CreateCustomerGroupRequest) {
      const body = await request<CustomerGroupEntityResponse>(
        base,
        { method: "POST", body: input }
      );
      return body.customerGroup;
    },

    async update(id: string, input: UpdateCustomerGroupRequest) {
      const body = await request<CustomerGroupEntityResponse>(
        `${base}/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.customerGroup;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`${base}/${segment(id)}`, {
        method: "DELETE",
      });
    },

    members: {
      async list(groupId: string) {
        return await request<{ customerIds: string[]; count: number }>(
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
        return body.customerGroup;
      },

      async remove(groupId: string, customerIds: string[]) {
        const body = await request<
          CustomerGroupEntityResponse
        >(`${base}/${segment(groupId)}/customers`, {
          method: "POST",
          body: { remove: customerIds },
        });
        return body.customerGroup;
      },
    },
  };
}
