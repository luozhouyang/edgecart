import type { DeletedResponse } from "../common/pagination";
import type { CampaignDTO } from "../dto/promotion";
import type { CreateCampaignRequest } from "../dto/promotion-requests";

export interface AdminCampaignsResource {
  list(): Promise<CampaignDTO[]>;
  create(input: CreateCampaignRequest): Promise<CampaignDTO>;
  get(id: string): Promise<CampaignDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
