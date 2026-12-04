import type { DeletedResponse, ListResponse } from "../common/pagination";
import type { RegionDTO } from "../dto/region";
import type { CreateRegionRequest, UpdateRegionRequest } from "../dto/sales-requests";
import type { AdminListQuery } from "./common";

export interface AdminRegionsResource {
  list(query?: AdminListQuery): Promise<ListResponse<"regions", RegionDTO>>;
  get(id: string): Promise<RegionDTO>;
  create(input: CreateRegionRequest): Promise<RegionDTO>;
  update(id: string, input: UpdateRegionRequest): Promise<RegionDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
