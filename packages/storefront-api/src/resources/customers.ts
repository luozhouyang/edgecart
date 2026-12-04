import type {
  CustomerAddressEntityResponse,
  CustomerAddressRequest,
  CustomerEntityResponse,
  DeletedResponse,
  StorefrontCustomerResponse,
  StorefrontCustomersResource,
} from "@edgecart/contract";
import type { StorefrontRequest } from "../client";
import { segment } from "./_query";

function addressPath(id: string): string {
  return `/store/customer/addresses/${segment(id)}`;
}

export function createStorefrontCustomersResource(
  request: StorefrontRequest
): StorefrontCustomersResource {
  return {
    async ensure() {
      const body = await request<CustomerEntityResponse>("/store/customer", {
        method: "POST",
      });
      return body.customer;
    },

    async get() {
      const body = await request<StorefrontCustomerResponse>(
        "/store/customer"
      );
      return body.customer;
    },

    addresses: {
      async create(input: CustomerAddressRequest) {
        const body = await request<CustomerAddressEntityResponse>(
          "/store/customer/addresses",
          { method: "POST", body: input }
        );
        return body.address;
      },

      async update(id: string, input: CustomerAddressRequest) {
        const body = await request<CustomerAddressEntityResponse>(
          addressPath(id),
          { method: "POST", body: input }
        );
        return body.address;
      },

      async delete(id: string) {
        return await request<DeletedResponse>(addressPath(id), {
          method: "DELETE",
        });
      },
    },
  };
}
