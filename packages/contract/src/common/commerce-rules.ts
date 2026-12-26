export type CommerceRuleKind = "discount" | "checkout";

export interface CommerceRuleConditions {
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

export type DiscountRuleAction =
  | OrderDiscountPercentAction
  | OrderDiscountAmountAction
  | LineDiscountPercentAction;

export interface BlockCheckoutAction {
  type: "block_checkout";
  reason: string;
}

export type CheckoutRuleAction = BlockCheckoutAction;

export interface DiscountRule {
  id: string;
  name?: string;
  /** Normalized at parse time; defaults to true. */
  enabled: boolean;
  when: CommerceRuleConditions;
  then: DiscountRuleAction;
}

export interface CheckoutRule {
  id: string;
  name?: string;
  /** Normalized at parse time; defaults to true. */
  enabled: boolean;
  when: CommerceRuleConditions;
  then: CheckoutRuleAction;
}

export type CommerceRule = DiscountRule | CheckoutRule;

export interface DiscountRuleDocument {
  rules: DiscountRule[];
}

export interface CheckoutRuleDocument {
  rules: CheckoutRule[];
}

export interface CommerceRuleConditionsInput {
  currencyCode?: string;
  subtotalMin?: number;
  subtotalMax?: number;
  itemCountMin?: number;
  itemCountMax?: number;
  productIds?: string[];
  variantIds?: string[];
}

/** Untrusted `then` input; every field is optional. */
export interface CommerceRuleActionInput {
  type?: string;
  percent?: number;
  amountMinor?: number;
  code?: string;
  productIds?: string[];
  variantIds?: string[];
  reason?: string;
}

export interface CommerceRuleInput {
  id?: string;
  name?: string;
  enabled?: boolean;
  when?: CommerceRuleConditionsInput;
  then?: CommerceRuleActionInput;
}

export interface CommerceRuleDocumentInput {
  rules?: CommerceRuleInput[];
}

export type CreateCommerceRuleSetRequest =
  | CommerceRuleDocumentInput
  | CommerceRuleInput[];

export interface SimulateCommerceRulesRequest {
  rules?: CommerceRuleInput[];
  ruleSetId?: string;
  cartId: string;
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
