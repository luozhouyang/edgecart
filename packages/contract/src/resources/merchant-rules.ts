import type {
  HostCartAdjustment,
  SimulateMerchantRulesRequest,
  CreateMerchantRuleSetRequest,
} from "../common/merchant-rules";
import type { MerchantRuleSetDTO } from "../dto/plugin";

export interface MerchantSimulationTotals {
  itemTotal: number;
  itemSubtotal: number;
  shippingTotal: number;
  shippingSubtotal: number;
  discountTotal: number;
  taxTotal: number;
  subtotal: number;
  total: number;
}

export interface MerchantSimulationResponse {
  cartId: string;
  ruleSetId: string | null;
  currencyCode: string;
  adjustments: HostCartAdjustment[];
  block: { ruleId: string; reason: string } | null;
  matched: string[];
  dropped: { ruleId: string; reason: string }[];
  totals: MerchantSimulationTotals;
  originalTotals: MerchantSimulationTotals;
}

export interface AdminMerchantRuleSetsResource {
  list(): Promise<{
    ruleSets: MerchantRuleSetDTO[];
    active: MerchantRuleSetDTO | null;
  }>;
  create(input: CreateMerchantRuleSetRequest): Promise<MerchantRuleSetDTO>;
  simulate(
    input: SimulateMerchantRulesRequest
  ): Promise<MerchantSimulationResponse>;
  activate(id: string): Promise<MerchantRuleSetDTO>;
  archive(id: string): Promise<MerchantRuleSetDTO>;
}
