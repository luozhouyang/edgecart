export type PromotionType = "standard" | "buyget";

export type PromotionStatus = "draft" | "active" | "inactive";

export type ApplicationMethodType = "fixed" | "percentage";

export type ApplicationTargetType = "order" | "items" | "shipping_methods";

export type ApplicationAllocation = "each" | "across" | "once";

export type PromotionRuleOperator =
  | "eq"
  | "ne"
  | "in"
  | "nin"
  | "gt"
  | "gte"
  | "lt"
  | "lte";
