import type {
  HostCartAdjustment,
  SimulateMerchantRulesRequest,
  CreateMerchantRuleSetRequest,
} from "../common/merchant-rules";
import type { MerchantRuleSetDTO } from "../dto/plugin";

export interface MerchantSimulationTotals {
  item_total: number;
  item_subtotal: number;
  shipping_total: number;
  shipping_subtotal: number;
  discount_total: number;
  tax_total: number;
  subtotal: number;
  total: number;
}

export interface MerchantSimulationResponse {
  cart_id: string;
  rule_set_id: string | null;
  currency_code: string;
  adjustments: HostCartAdjustment[];
  block: { ruleId: string; reason: string } | null;
  matched: string[];
  dropped: { ruleId: string; reason: string }[];
  totals: MerchantSimulationTotals;
  original_totals: MerchantSimulationTotals;
}

export interface AdminMerchantRuleSetsResource {
  list(): Promise<{
    rule_sets: MerchantRuleSetDTO[];
    active: MerchantRuleSetDTO | null;
  }>;
  create(input: CreateMerchantRuleSetRequest): Promise<MerchantRuleSetDTO>;
  simulate(
    input: SimulateMerchantRulesRequest
  ): Promise<MerchantSimulationResponse>;
  activate(id: string): Promise<MerchantRuleSetDTO>;
  archive(id: string): Promise<MerchantRuleSetDTO>;
}
