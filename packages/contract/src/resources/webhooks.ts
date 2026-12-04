import type { DeletedResponse, ListResponse } from "../common/pagination";
import type {
  WebhookDeliveryDTO,
  WebhookEndpointDTO,
} from "../dto/webhook";
import type {
  CreateWebhookEndpointRequest,
  UpdateWebhookEndpointRequest,
} from "../dto/observability";

export interface WebhookEndpointListResponse {
  webhook_endpoints: WebhookEndpointDTO[];
  count: number;
}

export interface WebhookDeliveryListQuery {
  endpoint_id?: string;
  status?: string;
  limit?: number;
  offset?: number;
}

export interface AdminWebhookEndpointsResource {
  list(): Promise<WebhookEndpointListResponse>;
  create(input: CreateWebhookEndpointRequest): Promise<WebhookEndpointDTO>;
  get(id: string): Promise<WebhookEndpointDTO>;
  update(
    id: string,
    input: UpdateWebhookEndpointRequest
  ): Promise<WebhookEndpointDTO>;
  delete(id: string): Promise<DeletedResponse>;
  rotateSecret(id: string): Promise<WebhookEndpointDTO>;
}

export interface AdminWebhookDeliveriesResource {
  list(
    query?: WebhookDeliveryListQuery
  ): Promise<ListResponse<"webhook_deliveries", WebhookDeliveryDTO>>;
}
