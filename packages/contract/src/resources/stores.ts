import type { ListResponse, DeletedResponse } from "../common/pagination";
import type { StoreLocaleListResponse } from "../responses";
import type {
  CreateStoreLocaleRequest,
  StoreBootstrapResponse,
  StoreDTO,
  StoreLocaleDTO,
} from "../dto/store";
import type { CreateStoreRequest, UpdateStoreRequest } from "../dto/sales-requests";
import type { AdminListQuery } from "./common";

export interface AdminStoreLocalesResource {
  list(): Promise<StoreLocaleListResponse>;
  create(input: CreateStoreLocaleRequest): Promise<StoreLocaleDTO>;
  delete(id: string): Promise<DeletedResponse>;
  setDefault(id: string): Promise<StoreLocaleDTO>;
}

export interface AdminStoresResource {
  list(query?: AdminListQuery): Promise<ListResponse<"stores", StoreDTO>>;
  get(id: string): Promise<StoreDTO>;
  create(input: CreateStoreRequest): Promise<StoreDTO>;
  update(id: string, input: UpdateStoreRequest): Promise<StoreDTO>;
  delete(id: string): Promise<DeletedResponse>;
  bootstrap(): Promise<StoreBootstrapResponse>;
  locales: AdminStoreLocalesResource;
}
