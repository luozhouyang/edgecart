import type { DeletedResponse, ListResponse } from "../common/pagination";
import type { ApiKeyCreatedDTO, ApiKeyDTO } from "../dto/api-key";
import type { CreateApiKeyRequest } from "../dto/sales-requests";
import type { AdminListQuery } from "./common";

export interface AdminApiKeysResource {
  list(query?: AdminListQuery): Promise<ListResponse<"api_keys", ApiKeyDTO>>;
  create(input: CreateApiKeyRequest): Promise<ApiKeyCreatedDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
