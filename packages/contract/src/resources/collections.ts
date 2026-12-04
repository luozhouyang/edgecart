import type { DeletedResponse, ListResponse } from "../common/pagination";
import type { ProductCollectionDTO } from "../dto/product";
import type {
  CreateCollectionRequest,
  UpdateCollectionRequest,
} from "../dto/catalog-requests";
import type { AdminListQuery } from "./common";

export interface CollectionListQuery extends AdminListQuery {
  handle?: string;
  external_id?: string;
}

export interface AdminCollectionsResource {
  list(
    query?: CollectionListQuery
  ): Promise<ListResponse<"collections", ProductCollectionDTO>>;
  create(input: CreateCollectionRequest): Promise<ProductCollectionDTO>;
  get(id: string): Promise<ProductCollectionDTO>;
  update(
    id: string,
    input: UpdateCollectionRequest
  ): Promise<ProductCollectionDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
