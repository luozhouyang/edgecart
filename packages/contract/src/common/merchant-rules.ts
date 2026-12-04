export interface MerchantRuleConditions {
  currencyCode?: string;
  subtotalMin?: number;
  subtotalMax?: number;
  itemCountMin?: number;
  itemCountMax?: number;
  productIds?: string[];
  variantIds?: string[];
}

export interface OrderDiscountPercentAction {
  type: "order_discount_percent";
  percent: number;
  code?: string;
}

export interface OrderDiscountAmountAction {
  type: "order_discount_amount";
  amountMinor: number;
  code?: string;
}

export interface LineDiscountPercentAction {
  type: "line_discount_percent";
  percent: number;
  productIds?: string[];
  variantIds?: string[];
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
  currencyCode?: string;
  subtotalMin?: number;
  subtotalMax?: number;
  itemCountMin?: number;
  itemCountMax?: number;
  productIds?: string[];
  variantIds?: string[];
}

/** Untrusted `then` input; every field is optional. */
export interface MerchantRuleActionInput {
  type?: string;
  percent?: number;
  amountMinor?: number;
  code?: string;
  productIds?: string[];
  variantIds?: string[];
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
  ruleSetId?: string;
  cartId?: string;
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
