import type { AdminFulfillmentsResource, ShipFulfillmentRequest, FulfillmentEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";

function fulfillmentPath(id: string): string {
  return `/fulfillments/${encodeURIComponent(id)}`;
}

export function createFulfillmentsResource(
  request: AdminRequest
): AdminFulfillmentsResource {
  return {
    async get(id: string) {
      const body = await request<FulfillmentEntityResponse>(
        fulfillmentPath(id)
      );
      return body.fulfillment;
    },

    async ship(id: string, input: ShipFulfillmentRequest) {
      const body = await request<FulfillmentEntityResponse>(
        `${fulfillmentPath(id)}/ship`,
        { method: "POST", body: input }
      );
      return body.fulfillment;
    },

    async deliver(id: string) {
      const body = await request<FulfillmentEntityResponse>(
        `${fulfillmentPath(id)}/deliver`,
        { method: "POST", body: {} }
      );
      return body.fulfillment;
    },

    async cancel(id: string) {
      const body = await request<FulfillmentEntityResponse>(
        `${fulfillmentPath(id)}/cancel`,
        { method: "POST", body: {} }
      );
      return body.fulfillment;
    },
  };
}
