import type { DeletedResponse } from "../common/pagination";
import type { CampaignDTO } from "../dto/promotion";
import type {
  CreateCampaignRequest,
  UpdateCampaignRequest,
} from "../dto/promotion-requests";

export interface AdminCampaignsResource {
  list(): Promise<CampaignDTO[]>;
  create(input: CreateCampaignRequest): Promise<CampaignDTO>;
  get(id: string): Promise<CampaignDTO>;
  update(id: string, input: UpdateCampaignRequest): Promise<CampaignDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
