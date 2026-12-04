export interface MerchantRuleConditions {
  currency_code?: string;
  subtotal_min?: number;
  subtotal_max?: number;
  item_count_min?: number;
  item_count_max?: number;
  product_ids?: string[];
  variant_ids?: string[];
}

export interface OrderDiscountPercentAction {
  type: "order_discount_percent";
  percent: number;
  code?: string;
}

export interface OrderDiscountAmountAction {
  type: "order_discount_amount";
  amount_minor: number;
  code?: string;
}

export interface LineDiscountPercentAction {
  type: "line_discount_percent";
  percent: number;
  product_ids?: string[];
  variant_ids?: string[];
  code?: string;
}

export interface BlockCheckoutAction {
  type: "block_checkout";
  reason: string;
}

export type MerchantRuleAction =
  | OrderDiscountPercentAction
  | OrderDiscountAmountAction
  | LineDiscountPercentAction
  | BlockCheckoutAction;

export interface MerchantRule {
  id: string;
  name?: string;
  /** Normalized at parse time; defaults to true. */
  enabled: boolean;
  when: MerchantRuleConditions;
  then: MerchantRuleAction;
}

export interface MerchantRuleDocument {
  rules: MerchantRule[];
}

export interface MerchantRuleConditionsInput {
  currency_code?: string;
  subtotal_min?: number;
  subtotal_max?: number;
  item_count_min?: number;
  item_count_max?: number;
  product_ids?: string[];
  variant_ids?: string[];
}

/** Untrusted `then` input; every field is optional. */
export interface MerchantRuleActionInput {
  type?: string;
  percent?: number;
  amount_minor?: number;
  code?: string;
  product_ids?: string[];
  variant_ids?: string[];
  reason?: string;
}

/** Untrusted merchant rule input; every field is optional. */
export interface MerchantRuleInput {
  id?: string;
  name?: string;
  enabled?: boolean;
  when?: MerchantRuleConditionsInput;
  then?: MerchantRuleActionInput;
}

export interface MerchantRuleDocumentInput {
  rules?: MerchantRuleInput[];
}

export type CreateMerchantRuleSetRequest =
  | MerchantRuleDocumentInput
  | MerchantRuleInput[];

export interface SimulateMerchantRulesRequest {
  rules?: MerchantRuleInput[];
  rule_set_id?: string;
  cart_id?: string;
}

export type HostCartAdjustmentKind =
  | "line_discount"
  | "order_discount"
  | "shipping_discount";

export interface HostCartAdjustment {
  kind: HostCartAdjustmentKind;
  targetId?: string;
  code?: string;
  message?: string;
  amount: { currency: string; minorUnits: number };
}
