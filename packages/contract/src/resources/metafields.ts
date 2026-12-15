import type { DeletedResponse, EntityResponse, ListResponse } from "../common/pagination";
import type {
  CreateMetafieldDefinitionRequest,
  MetafieldDTO,
  MetafieldDefinitionDTO,
  MetafieldOwnerType,
  UpdateMetafieldDefinitionRequest,
  UpsertMetafieldsRequest,
} from "../dto/metafield";
import type { AdminListQuery } from "./common";

export type MetafieldDefinitionEntityResponse = EntityResponse<
  "metafieldDefinition",
  MetafieldDefinitionDTO
>;
export type MetafieldDefinitionListResponse = ListResponse<
  "metafieldDefinitions",
  MetafieldDefinitionDTO
>;
export type MetafieldListResponse = { metafields: MetafieldDTO[] };

export interface MetafieldDefinitionListQuery extends AdminListQuery {
  ownerType?: MetafieldOwnerType;
  namespace?: string;
  key?: string;
}

export interface MetafieldListQuery {
  ownerType: MetafieldOwnerType;
  ownerId: string;
}

export interface DeleteMetafieldDefinitionOptions {
  force?: boolean;
}

export interface AdminMetafieldsResource {
  listDefinitions(
    query?: MetafieldDefinitionListQuery
  ): Promise<MetafieldDefinitionListResponse>;
  createDefinition(
    input: CreateMetafieldDefinitionRequest
  ): Promise<MetafieldDefinitionDTO>;
  updateDefinition(
    id: string,
    input: UpdateMetafieldDefinitionRequest
  ): Promise<MetafieldDefinitionDTO>;
  deleteDefinition(
    id: string,
    options?: DeleteMetafieldDefinitionOptions
  ): Promise<DeletedResponse>;
  listValues(query: MetafieldListQuery): Promise<MetafieldDTO[]>;
  upsertValues(input: UpsertMetafieldsRequest): Promise<MetafieldDTO[]>;
  deleteValue(id: string): Promise<DeletedResponse>;
}
