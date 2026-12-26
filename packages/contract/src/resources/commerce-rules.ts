import type {
  CommerceRuleKind,
  HostCartAdjustment,
  SimulateCommerceRulesRequest,
  CreateCommerceRuleSetRequest,
} from "../common/commerce-rules";
import type { CommerceRuleSetDTO } from "../dto/plugin";

export interface CommerceSimulationTotals {
  itemTotal: number;
  itemSubtotal: number;
  shippingTotal: number;
  shippingSubtotal: number;
  discountTotal: number;
  taxTotal: number;
  subtotal: number;
  total: number;
}

export interface CommerceSimulationResponse {
  cartId: string;
  ruleSetId: string | null;
  kind: CommerceRuleKind;
  currencyCode: string;
  adjustments: HostCartAdjustment[];
  block: { ruleId: string; reason: string } | null;
  matched: string[];
  dropped: { ruleId: string; reason: string }[];
  totals: CommerceSimulationTotals;
  originalTotals: CommerceSimulationTotals;
}

export interface AdminCommerceRuleSetsResource {
  list(kind: CommerceRuleKind): Promise<{
    ruleSets: CommerceRuleSetDTO[];
    active: CommerceRuleSetDTO | null;
  }>;
  create(
    kind: CommerceRuleKind,
    input: CreateCommerceRuleSetRequest
  ): Promise<CommerceRuleSetDTO>;
  simulate(
    kind: CommerceRuleKind,
    input: SimulateCommerceRulesRequest
  ): Promise<CommerceSimulationResponse>;
  activate(kind: CommerceRuleKind, id: string): Promise<CommerceRuleSetDTO>;
  archive(kind: CommerceRuleKind, id: string): Promise<CommerceRuleSetDTO>;
}
