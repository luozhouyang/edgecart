import type { DeletedResponse } from "../common/pagination";
import type { PromotionDTO, PromotionRuleDTO } from "../dto/promotion";
import type {
  CreatePromotionRequest,
  PromotionRuleRequest,
  UpdatePromotionRequest,
} from "../dto/promotion-requests";
import type { PromotionStatus } from "../dto/promotion-status";

export interface PromotionListQuery {
  status?: PromotionStatus;
  campaign_id?: string;
}

export interface AdminPromotionsResource {
  list(query?: PromotionListQuery): Promise<PromotionDTO[]>;
  create(input: CreatePromotionRequest): Promise<PromotionDTO>;
  get(id: string): Promise<PromotionDTO>;
  update(id: string, input: UpdatePromotionRequest): Promise<PromotionDTO>;
  delete(id: string): Promise<DeletedResponse>;
  createRule(
    promotionId: string,
    input: PromotionRuleRequest
  ): Promise<PromotionRuleDTO>;
  deleteRule(ruleId: string): Promise<DeletedResponse>;
}
