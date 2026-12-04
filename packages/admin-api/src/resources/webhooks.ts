import type { AdminWebhookDeliveriesResource, AdminWebhookEndpointsResource, CreateWebhookEndpointRequest, DeletedResponse, UpdateWebhookEndpointRequest, WebhookEndpointListResponse, WebhookDeliveryListResponse, WebhookEndpointEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createWebhookEndpointsResource(
  request: AdminRequest
): AdminWebhookEndpointsResource {
  const base = "/webhook-endpoints";

  return {
    async list() {
      return await request<WebhookEndpointListResponse>(base);
    },

    async create(input: CreateWebhookEndpointRequest) {
      const body = await request<
        WebhookEndpointEntityResponse
      >(base, { method: "POST", body: input });
      return body.webhookEndpoint;
    },

    async get(id: string) {
      const body = await request<
        WebhookEndpointEntityResponse
      >(`${base}/${segment(id)}`);
      return body.webhookEndpoint;
    },

    async update(id: string, input: UpdateWebhookEndpointRequest) {
      const body = await request<
        WebhookEndpointEntityResponse
      >(`${base}/${segment(id)}`, { method: "POST", body: input });
      return body.webhookEndpoint;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`${base}/${segment(id)}`, {
        method: "DELETE",
      });
    },

    async rotateSecret(id: string) {
      const body = await request<
        WebhookEndpointEntityResponse
      >(`${base}/${segment(id)}/rotate-secret`, { method: "POST" });
      return body.webhookEndpoint;
    },
  };
}

export function createWebhookDeliveriesResource(
  request: AdminRequest
): AdminWebhookDeliveriesResource {
  return {
    async list(query) {
      return await request<
        WebhookDeliveryListResponse
      >(
        withQuery("/webhook-deliveries", {
          endpointId: query?.endpointId,
          status: query?.status,
          limit: query?.limit,
          offset: query?.offset,
        })
      );
    },
  };
}
