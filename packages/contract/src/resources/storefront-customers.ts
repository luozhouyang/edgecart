import type { DeletedResponse } from "../common/pagination";
import type { CustomerAddressDTO, CustomerDTO } from "../dto/customer";
import type { CustomerAddressRequest } from "../dto/sales-requests";

export interface StorefrontCustomerAddressesResource {
  create(input: CustomerAddressRequest): Promise<CustomerAddressDTO>;
  update(
    id: string,
    input: CustomerAddressRequest
  ): Promise<CustomerAddressDTO>;
  delete(id: string): Promise<DeletedResponse>;
}

export interface StorefrontCustomersResource {
  /** Creates the buyer record for the signed-in session if it is missing. */
  ensure(): Promise<CustomerDTO>;
  get(): Promise<CustomerDTO | null>;
  addresses: StorefrontCustomerAddressesResource;
}
