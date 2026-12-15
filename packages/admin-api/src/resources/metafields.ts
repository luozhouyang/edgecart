import type {
  AdminMetafieldsResource,
  CreateMetafieldDefinitionRequest,
  DeletedResponse,
  MetafieldDefinitionEntityResponse,
  MetafieldDefinitionListResponse,
  MetafieldListResponse,
  UpdateMetafieldDefinitionRequest,
  UpsertMetafieldsRequest,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

function definitionPath(id: string): string {
  return `/metafield-definitions/${segment(id)}`;
}

export function createMetafieldsResource(
  request: AdminRequest
): AdminMetafieldsResource {
  return {
    async listDefinitions(query) {
      return await request<MetafieldDefinitionListResponse>(
        withQuery("/metafield-definitions", {
          ownerType: query?.ownerType,
          namespace: query?.namespace,
          key: query?.key,
          limit: query?.limit,
          offset: query?.offset,
          order: query?.order,
          q: query?.q,
        })
      );
    },

    async createDefinition(input: CreateMetafieldDefinitionRequest) {
      const body = await request<MetafieldDefinitionEntityResponse>(
        "/metafield-definitions",
        { method: "POST", body: input }
      );
      return body.metafieldDefinition;
    },

    async updateDefinition(
      id: string,
      input: UpdateMetafieldDefinitionRequest
    ) {
      const body = await request<MetafieldDefinitionEntityResponse>(
        definitionPath(id),
        { method: "POST", body: input }
      );
      return body.metafieldDefinition;
    },

    async deleteDefinition(id, options) {
      return await request<DeletedResponse>(
        withQuery(definitionPath(id), {
          force: options?.force ? "true" : undefined,
        }),
        { method: "DELETE" }
      );
    },

    async listValues(query) {
      const body = await request<MetafieldListResponse>(
        withQuery("/metafields", {
          ownerType: query.ownerType,
          ownerId: query.ownerId,
        })
      );
      return body.metafields;
    },

    async upsertValues(input: UpsertMetafieldsRequest) {
      const body = await request<MetafieldListResponse>("/metafields", {
        method: "PUT",
        body: input,
      });
      return body.metafields;
    },

    async deleteValue(id) {
      return await request<DeletedResponse>(`/metafields/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
