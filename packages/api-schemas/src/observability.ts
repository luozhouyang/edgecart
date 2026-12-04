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

export const createWebhookEndpointSchema = z
  .object({
    url: webhookUrlSchema,
    // A missing (or null) list subscribes to every event.
    events: webhookEventsSchema
      .nullable()
      .optional()
      .transform((value) => value ?? ["*"]),
    description: optionalDescription,
    active: z.boolean().optional().default(true),
  })
  .transform((body) => ({
    url: body.url,
    events: body.events,
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    active: body.active,
  }));

export const updateWebhookEndpointSchema = z
  .object({
    url: webhookUrlSchema.optional(),
    events: webhookEventsSchema.optional(),
    description: clearableDescription,
    active: z.boolean().optional(),
  })
  .transform((body) => ({
    ...(body.url !== undefined ? { url: body.url } : {}),
    ...(body.events !== undefined ? { events: body.events } : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.active !== undefined ? { active: body.active } : {}),
  }));

export type CreateWebhookEndpointInput = z.output<
  typeof createWebhookEndpointSchema
>;
export type UpdateWebhookEndpointInput = z.output<
  typeof updateWebhookEndpointSchema
>;

// ---------------------------------------------------------------------------
// merchant rules
// ---------------------------------------------------------------------------

export const MERCHANT_RULES_MAX_RULES = 50;
export const MERCHANT_RULES_MAX_BYTES = 32 * 1024;
export const MERCHANT_RULE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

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

const merchantRuleConditionsSchema = z
  .object({
    currency_code: z.string().regex(/^[a-z]{3}$/).optional(),
    subtotal_min: nonNegativeIntegerSchema.optional(),
    subtotal_max: nonNegativeIntegerSchema.optional(),
    item_count_min: nonNegativeIntegerSchema.optional(),
    item_count_max: nonNegativeIntegerSchema.optional(),
    product_ids: stringArraySchema.optional(),
    variant_ids: stringArraySchema.optional(),
  })
  .strict()
  .refine(
    (conditions) =>
      conditions.subtotal_min === undefined ||
      conditions.subtotal_max === undefined ||
      conditions.subtotal_min <= conditions.subtotal_max,
    {
      message: "must not be greater than subtotal_max",
      path: ["subtotal_min"],
    }
  )
  .refine(
    (conditions) =>
      conditions.item_count_min === undefined ||
      conditions.item_count_max === undefined ||
      conditions.item_count_min <= conditions.item_count_max,
    {
      message: "must not be greater than item_count_max",
      path: ["item_count_min"],
    }
  );

const merchantRuleActionSchema = z.discriminatedUnion("type", [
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
      amount_minor: positiveIntegerSchema,
      code: z.string().max(100).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("line_discount_percent"),
      percent: percentSchema,
      product_ids: stringArraySchema.optional(),
      variant_ids: stringArraySchema.optional(),
      code: z.string().max(100).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("block_checkout"),
      reason: z.string().min(1).max(500),
    })
    .strict(),
]);

const merchantRuleSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(
        MERCHANT_RULE_ID_PATTERN,
        "must start with a lowercase letter and contain only lowercase letters, digits, underscores or dashes (max 64)"
      ),
    name: z.string().max(100).optional(),
    enabled: z.boolean().default(true),
    when: merchantRuleConditionsSchema,
    then: merchantRuleActionSchema,
  })
  .strict();

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

const merchantRuleListSchema = z
  .array(merchantRuleSchema)
  .max(MERCHANT_RULES_MAX_RULES)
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
      utf8ByteLength(JSON.stringify({ rules })) > MERCHANT_RULES_MAX_BYTES
    ) {
      ctx.addIssue({
        code: "custom",
        message: `serialized rule set must not exceed ${MERCHANT_RULES_MAX_BYTES} bytes`,
        path: [],
      });
    }
  });

const merchantRuleDocumentSchema = z.strictObject({
  rules: merchantRuleListSchema,
});

/**
 * Accepts either the full document or a bare rule array and normalizes both
 * to the document shape the services store and evaluate.
 */
export const createMerchantRuleSetSchema = z
  .union([merchantRuleDocumentSchema, merchantRuleListSchema])
  .transform((input) => (Array.isArray(input) ? { rules: input } : input));

export const simulateMerchantRulesSchema = z
  .strictObject({
    rules: merchantRuleListSchema.optional(),
    rule_set_id: optionalIdSchema,
    cart_id: requiredString(64),
  })
  .refine(
    (body) =>
      (body.rules !== undefined) !== (body.rule_set_id !== undefined),
    {
      message: "Provide exactly one of rules or rule_set_id",
      path: ["rules"],
    }
  )
  .transform((body) => ({
    ...(body.rules !== undefined ? { rules: body.rules } : {}),
    ...(body.rule_set_id !== undefined
      ? { ruleSetId: body.rule_set_id }
      : {}),
    cartId: body.cart_id,
  }));

export type CreateMerchantRuleSetInput = z.output<
  typeof createMerchantRuleSetSchema
>;
export type SimulateMerchantRulesInput = z.output<
  typeof simulateMerchantRulesSchema
>;
