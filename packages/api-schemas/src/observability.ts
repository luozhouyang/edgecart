import { z } from "zod";
import {
  metadataSchema,
  optionalIdSchema,
  optionalString,
  requiredString,
} from "./common";

export const webhookPayloadSchema = metadataSchema;

export const WEBHOOK_MAX_EVENTS = 50;
export const WEBHOOK_MAX_URL_LENGTH = 2048;
export const WEBHOOK_MAX_DESCRIPTION_LENGTH = 500;

const webhookUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(WEBHOOK_MAX_URL_LENGTH);

/**
 * The event names themselves (exact names or `*`) are validated as an
 * explicit delivery policy by `@edgecart/commerce-observability`, because a
 * pattern such as `order.*` would silently subscribe to nothing.
 */
const webhookEventsSchema = z
  .array(z.string())
  .min(1)
  .max(WEBHOOK_MAX_EVENTS);

/** Optional `description`; `null` is treated as absent like the services do. */
const optionalDescription = optionalString(WEBHOOK_MAX_DESCRIPTION_LENGTH);

/**
 * Update payloads use `null` to clear the description; the empty string is
 * normalized to `null` as well.
 */
const clearableDescription = z
  .string()
  .trim()
  .max(WEBHOOK_MAX_DESCRIPTION_LENGTH)
  .nullable()
  .optional()
  .transform((value) => (value === "" ? null : value));

export const createWebhookEndpointSchema = z.object({
  url: webhookUrlSchema,
  // A missing (or null) list subscribes to every event.
  events: webhookEventsSchema
    .nullable()
    .optional()
    .transform((value) => value ?? ["*"]),
  description: optionalDescription,
  active: z.boolean().optional().default(true),
});

export const updateWebhookEndpointSchema = z.object({
  url: webhookUrlSchema.optional(),
  events: webhookEventsSchema.optional(),
  description: clearableDescription,
  active: z.boolean().optional(),
});

export type CreateWebhookEndpointInput = z.output<
  typeof createWebhookEndpointSchema
>;
export type UpdateWebhookEndpointInput = z.output<
  typeof updateWebhookEndpointSchema
>;

// ---------------------------------------------------------------------------
// commerce rules (discount + checkout)
// ---------------------------------------------------------------------------

export const COMMERCE_RULES_MAX_RULES = 50;
export const COMMERCE_RULES_MAX_BYTES = 32 * 1024;
export const COMMERCE_RULE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

const nonNegativeIntegerSchema = z
  .number()
  .int()
  .min(0)
  .refine(Number.isSafeInteger, { message: "must be a safe integer" });
const percentSchema = z.number().gt(0).lte(100);
const positiveIntegerSchema = z
  .number()
  .int()
  .positive()
  .refine(Number.isSafeInteger, { message: "must be a safe integer" });
const stringArraySchema = z.array(z.string().min(1)).max(50);

const commerceRuleConditionsSchema = z
  .object({
    currencyCode: z.string().regex(/^[a-z]{3}$/).optional(),
    subtotalMin: nonNegativeIntegerSchema.optional(),
    subtotalMax: nonNegativeIntegerSchema.optional(),
    itemCountMin: nonNegativeIntegerSchema.optional(),
    itemCountMax: nonNegativeIntegerSchema.optional(),
    productIds: stringArraySchema.optional(),
    variantIds: stringArraySchema.optional(),
  })
  .strict()
  .refine(
    (conditions) =>
      conditions.subtotalMin === undefined ||
      conditions.subtotalMax === undefined ||
      conditions.subtotalMin <= conditions.subtotalMax,
    {
      message: "must not be greater than subtotalMax",
      path: ["subtotalMin"],
    }
  )
  .refine(
    (conditions) =>
      conditions.itemCountMin === undefined ||
      conditions.itemCountMax === undefined ||
      conditions.itemCountMin <= conditions.itemCountMax,
    {
      message: "must not be greater than itemCountMax",
      path: ["itemCountMin"],
    }
  );

const discountRuleActionSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("order_discount_percent"),
      percent: percentSchema,
      code: z.string().max(100).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("order_discount_amount"),
      amountMinor: positiveIntegerSchema,
      code: z.string().max(100).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("line_discount_percent"),
      percent: percentSchema,
      productIds: stringArraySchema.optional(),
      variantIds: stringArraySchema.optional(),
      code: z.string().max(100).optional(),
    })
    .strict(),
]);

const checkoutRuleActionSchema = z
  .object({
    type: z.literal("block_checkout"),
    reason: z.string().min(1).max(500),
  })
  .strict();

const ruleBase = {
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(
      COMMERCE_RULE_ID_PATTERN,
      "must start with a lowercase letter and contain only lowercase letters, digits, underscores or dashes (max 64)"
    ),
  name: z.string().max(100).optional(),
  enabled: z.boolean().default(true),
  when: commerceRuleConditionsSchema,
};

const discountRuleSchema = z
  .object({
    ...ruleBase,
    then: discountRuleActionSchema,
  })
  .strict();

const checkoutRuleSchema = z
  .object({
    ...ruleBase,
    then: checkoutRuleActionSchema,
  })
  .strict();

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function ruleListSchema<T extends z.ZodType<{ id: string }>>(ruleSchema: T) {
  return z
    .array(ruleSchema)
    .max(COMMERCE_RULES_MAX_RULES)
    .superRefine((rules, ctx) => {
      const ids = new Set<string>();
      rules.forEach((rule, index) => {
        if (ids.has(rule.id)) {
          ctx.addIssue({
            code: "custom",
            message: `duplicates rule id "${rule.id}"`,
            path: [index, "id"],
          });
        }
        ids.add(rule.id);
      });

      if (
        utf8ByteLength(JSON.stringify({ rules })) > COMMERCE_RULES_MAX_BYTES
      ) {
        ctx.addIssue({
          code: "custom",
          message: `serialized rule set must not exceed ${COMMERCE_RULES_MAX_BYTES} bytes`,
          path: [],
        });
      }
    });
}

const discountRuleListSchema = ruleListSchema(discountRuleSchema);
const checkoutRuleListSchema = ruleListSchema(checkoutRuleSchema);

const discountRuleDocumentSchema = z.strictObject({
  rules: discountRuleListSchema,
});

const checkoutRuleDocumentSchema = z.strictObject({
  rules: checkoutRuleListSchema,
});

/**
 * Accepts either the full document or a bare rule array and normalizes both
 * to the document shape the services store and evaluate.
 */
export const createDiscountRuleSetSchema = z
  .union([discountRuleDocumentSchema, discountRuleListSchema])
  .transform((input) => (Array.isArray(input) ? { rules: input } : input));

export const createCheckoutRuleSetSchema = z
  .union([checkoutRuleDocumentSchema, checkoutRuleListSchema])
  .transform((input) => (Array.isArray(input) ? { rules: input } : input));

const simulationFields = {
  ruleSetId: optionalIdSchema,
  cartId: requiredString(64),
};

export const simulateDiscountRulesSchema = z
  .strictObject({
    rules: discountRuleListSchema.optional(),
    ...simulationFields,
  })
  .refine(
    (body) =>
      (body.rules !== undefined) !== (body.ruleSetId !== undefined),
    {
      message: "Provide exactly one of rules or ruleSetId",
      path: ["rules"],
    }
  );

export const simulateCheckoutRulesSchema = z
  .strictObject({
    rules: checkoutRuleListSchema.optional(),
    ...simulationFields,
  })
  .refine(
    (body) =>
      (body.rules !== undefined) !== (body.ruleSetId !== undefined),
    {
      message: "Provide exactly one of rules or ruleSetId",
      path: ["rules"],
    }
  );

export type CreateDiscountRuleSetInput = z.output<
  typeof createDiscountRuleSetSchema
>;
export type CreateCheckoutRuleSetInput = z.output<
  typeof createCheckoutRuleSetSchema
>;
export type SimulateDiscountRulesInput = z.output<
  typeof simulateDiscountRulesSchema
>;
export type SimulateCheckoutRulesInput = z.output<
  typeof simulateCheckoutRulesSchema
>;
