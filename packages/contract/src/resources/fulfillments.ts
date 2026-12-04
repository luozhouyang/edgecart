import type { FulfillmentDTO } from "../dto/fulfillment";
import type { ShipFulfillmentRequest } from "../dto/fulfillment-inputs";

export interface AdminFulfillmentsResource {
  get(id: string): Promise<FulfillmentDTO>;
  ship(id: string, input: ShipFulfillmentRequest): Promise<FulfillmentDTO>;
  deliver(id: string): Promise<FulfillmentDTO>;
  cancel(id: string): Promise<FulfillmentDTO>;
}
