import type { ApiKeyType } from "./dto/api-key";
import type { HostCartAdjustmentKind } from "./common/commerce-rules";
import type {
  CustomerSegmentRuleField,
  CustomerSegmentRuleMatch,
  CustomerSegmentRuleOperator,
} from "./dto/customer";
import type { ProductStatus } from "./dto/catalog-status";
import type { EmailDeliveryStatus, EmailTemplate } from "./dto/email";
import type { OrderStatus } from "./dto/order-status";
import type {
  PaymentCollectionStatus,
  PaymentSessionStatus,
  RefundStatus,
} from "./dto/payment-status";
import type { PriceListStatus, PriceListType } from "./dto/pricing-status";
import type { PriceRuleOperator } from "./dto/pricing";
import type {
  ApplicationAllocation,
  ApplicationMethodType,
  ApplicationTargetType,
  PromotionRuleOperator,
  PromotionStatus,
  PromotionType,
} from "./dto/promotion-status";
import type { StoreRole, StoreStatus } from "./dto/store";
import type { TaxRateRuleReference } from "./dto/tax-status";
import type { TranslationEntityType } from "./dto/translation";
import type { WebhookDeliveryStatus } from "./dto/webhook";

// Runtime enumerations shared by the HTTP schemas, domain schemas, and
// clients. API types live in @edgecart/contract; these arrays are the single
// runtime source for their values.

export const API_KEY_TYPES = [
  "publishable",
  "secret",
] as const satisfies readonly ApiKeyType[];

export const PRODUCT_STATUSES = [
  "draft",
  "proposed",
  "published",
  "rejected",
] as const satisfies readonly ProductStatus[];

export const EMAIL_TEMPLATES = [
  "order_confirmation",
] as const satisfies readonly EmailTemplate[];

export const EMAIL_DELIVERY_STATUSES = [
  "pending",
  "sent",
  "failed",
  "skipped",
] as const satisfies readonly EmailDeliveryStatus[];

export const ORDER_STATUSES = [
  "pending",
  "completed",
  "draft",
  "archived",
  "canceled",
  "requires_action",
] as const satisfies readonly OrderStatus[];

export const ORDER_PAYMENT_STATUSES = [
  "not_paid",
  "awaiting",
  "authorized",
  "partially_authorized",
  "captured",
  "partially_captured",
  "partially_refunded",
  "refunded",
  "canceled",
  "requires_action",
] as const;
export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];

export const ORDER_FULFILLMENT_STATUSES = [
  "not_fulfilled",
  "partially_fulfilled",
  "fulfilled",
  "partially_shipped",
  "shipped",
  "partially_delivered",
  "delivered",
  "canceled",
] as const;
export type OrderFulfillmentStatus =
  (typeof ORDER_FULFILLMENT_STATUSES)[number];

export const FULFILLMENT_STATUSES = [
  "not_fulfilled",
  "partially_fulfilled",
  "fulfilled",
  "partially_shipped",
  "shipped",
  "partially_delivered",
  "delivered",
  "canceled",
] as const;
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];

export const ORDER_CHANGE_TYPES = [
  "edit",
  "return",
  "claim",
  "exchange",
] as const;
export type OrderChangeType = (typeof ORDER_CHANGE_TYPES)[number];

export const ORDER_CHANGE_STATUSES = [
  "requested",
  "confirmed",
  "declined",
  "canceled",
] as const;
export type OrderChangeStatus = (typeof ORDER_CHANGE_STATUSES)[number];

export const RETURN_STATUSES = [
  "requested",
  "partially_received",
  "received",
  "canceled",
] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const CLAIM_TYPES = ["refund", "replace"] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

export const EXCHANGE_ITEM_TYPES = ["return", "add"] as const;
export type ExchangeItemType = (typeof EXCHANGE_ITEM_TYPES)[number];

export const PAYMENT_COLLECTION_STATUSES = [
  "not_paid",
  "awaiting",
  "authorized",
  "partially_authorized",
  "canceled",
  "failed",
  "partially_captured",
  "completed",
] as const satisfies readonly PaymentCollectionStatus[];

export const PAYMENT_SESSION_STATUSES = [
  "pending",
  "requires_more",
  "authorized",
  "error",
  "canceled",
  "pending_authorization",
] as const satisfies readonly PaymentSessionStatus[];

export const REFUND_STATUSES = [
  "pending",
  "succeeded",
  "failed",
  "canceled",
] as const satisfies readonly RefundStatus[];

export const OUTBOX_STATUSES = ["pending", "processed", "failed"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const PLUGIN_INSTALLATION_STATUSES = [
  "pending_consent",
  "installing",
  "active",
  "disabled",
  "upgrading",
  "uninstalling",
  "failed",
  "removed",
] as const;
export type PluginInstallationStatus =
  (typeof PLUGIN_INSTALLATION_STATUSES)[number];

export const PLUGIN_DELIVERY_STATUSES = [
  "pending",
  "delivered",
  "failed",
  "skipped",
] as const;
export type PluginDeliveryStatus =
  (typeof PLUGIN_DELIVERY_STATUSES)[number];

export const PLUGIN_INVOCATION_STATUSES = [
  "ok",
  "error",
  "timeout",
  "rejected",
] as const;
export type PluginInvocationStatus =
  (typeof PLUGIN_INVOCATION_STATUSES)[number];

export const PLUGIN_PUBLISHER_STATUSES = ["active", "suspended"] as const;
export type PluginPublisherStatus =
  (typeof PLUGIN_PUBLISHER_STATUSES)[number];

export const PLUGIN_REVIEW_STATUSES = [
  "pending",
  "approved",
  "rejected",
] as const;
export type PluginReviewStatus = (typeof PLUGIN_REVIEW_STATUSES)[number];

export const COMMERCE_RULE_STATUSES = [
  "draft",
  "active",
  "archived",
] as const;
export type CommerceRuleStatus = (typeof COMMERCE_RULE_STATUSES)[number];

export const PRICE_LIST_STATUSES = [
  "active",
  "draft",
] as const satisfies readonly PriceListStatus[];

export const PRICE_LIST_TYPES = [
  "sale",
  "override",
] as const satisfies readonly PriceListType[];

export const PRICE_RULE_OPERATORS = [
  "gte",
  "lte",
  "gt",
  "lt",
  "eq",
] as const satisfies readonly PriceRuleOperator[];

export const PROMOTION_TYPES = [
  "standard",
  "buyget",
] as const satisfies readonly PromotionType[];

export const PROMOTION_STATUSES = [
  "draft",
  "active",
  "inactive",
] as const satisfies readonly PromotionStatus[];

export const APPLICATION_METHOD_TYPES = [
  "fixed",
  "percentage",
] as const satisfies readonly ApplicationMethodType[];

export const APPLICATION_TARGET_TYPES = [
  "order",
  "items",
  "shipping_methods",
] as const satisfies readonly ApplicationTargetType[];

export const APPLICATION_ALLOCATIONS = [
  "each",
  "across",
  "once",
] as const satisfies readonly ApplicationAllocation[];

export const CUSTOMER_SEGMENT_RULE_MATCHES = [
  "all",
  "any",
] as const satisfies readonly CustomerSegmentRuleMatch[];

export const CUSTOMER_SEGMENT_RULE_FIELDS = [
  "customer.email",
  "customer.email_domain",
  "customer.first_name",
  "customer.last_name",
  "customer.country",
  "customer.created_at",
  "customer.orders_count",
  "customer.total_spent",
  "customer.first_order_at",
  "customer.last_order_at",
  "customer.group_ids",
] as const satisfies readonly CustomerSegmentRuleField[];

export const CUSTOMER_SEGMENT_RULE_OPERATORS = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "nin",
  "contains",
  "starts_with",
  "ends_with",
  "before",
  "after",
  "within_last_days",
  "exists",
] as const satisfies readonly CustomerSegmentRuleOperator[];

/**
 * Metafield rule fields are `customer.metafield.<namespace>.<key>` with
 * strict identifier parts (letters, digits, underscore, hyphen). Invalid or
 * extra separators fail closed.
 */
export const CUSTOMER_SEGMENT_METAFIELD_FIELD_PATTERN =
  /^customer\.metafield\.([A-Za-z0-9_-]{1,100})\.([A-Za-z0-9_-]{1,100})$/;

export function parseCustomerSegmentMetafieldField(
  field: string
): { namespace: string; key: string } | null {
  const match = CUSTOMER_SEGMENT_METAFIELD_FIELD_PATTERN.exec(field);
  if (!match) {
    return null;
  }
  return { namespace: match[1]!, key: match[2]! };
}

export const PROMOTION_RULE_OPERATORS = [
  "eq",
  "ne",
  "in",
  "nin",
  "gt",
  "gte",
  "lt",
  "lte",
] as const satisfies readonly PromotionRuleOperator[];

export const STORE_ROLES = [
  "owner",
  "admin",
  "member",
  "viewer",
] as const satisfies readonly StoreRole[];

export const STORE_STATUSES = [
  "active",
  "inactive",
  "suspended",
] as const satisfies readonly StoreStatus[];

export const TAX_RATE_RULE_REFERENCES = [
  "product",
  "product_type",
  "variant",
  "shipping_option",
] as const satisfies readonly TaxRateRuleReference[];

export const TRANSLATION_ENTITY_TYPES = [
  "product",
  "product_variant",
  "product_collection",
  "product_category",
] as const satisfies readonly TranslationEntityType[];

export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "delivered",
  "failed",
] as const satisfies readonly WebhookDeliveryStatus[];

export const SHIPPING_OPTION_PRICE_TYPES = ["flat", "calculated"] as const;
export type ShippingOptionPriceType =
  (typeof SHIPPING_OPTION_PRICE_TYPES)[number];

export const CAMPAIGN_BUDGET_TYPES = ["spend", "usage"] as const;
export type CampaignBudgetType = (typeof CAMPAIGN_BUDGET_TYPES)[number];

export const TRANSLATION_FIELDS = [
  "title",
  "subtitle",
  "description",
  "handle",
  "name",
] as const;
export type TranslationField = (typeof TRANSLATION_FIELDS)[number];

export const HOST_CART_ADJUSTMENT_KINDS = [
  "line_discount",
  "order_discount",
  "shipping_discount",
] as const satisfies readonly HostCartAdjustmentKind[];
