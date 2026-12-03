import {
    CommerceError,
    applyCartAdjustments,
    getCartForStore,
    isCommerceError,
    type CartDTO,
    type CartTotalsDTO,
} from "@edgecart/commerce";
import {
    activateMerchantRuleSet,
    archiveMerchantRuleSet,
    createMerchantRuleSet,
    evaluateMerchantRules,
    getActiveMerchantRuleSet,
    getMerchantRuleSet,
    listMerchantRuleSets,
    parseMerchantRuleList,
    type MerchantRule,
    type MerchantRuleDocumentInput,
    type MerchantRuleInput,
} from "@edgecart/merchant-rules";
import { readJsonObject } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

type CreateMerchantRuleSetRequest =
    | MerchantRuleDocumentInput
    | MerchantRuleInput[];

interface SimulateMerchantRulesRequest {
    rules?: MerchantRuleInput[];
    rule_set_id?: string;
    cart_id?: string;
}

const SIMULATE_KEYS = new Set(["rules", "rule_set_id", "cart_id"]);

const TOTALS_FIELDS = [
    "item_total",
    "item_subtotal",
    "shipping_total",
    "shipping_subtotal",
    "discount_total",
    "tax_total",
    "subtotal",
    "total",
] as const;

function pickTotals(totals: CartTotalsDTO) {
    return Object.fromEntries(
        TOTALS_FIELDS.map((field) => [field, totals[field]])
    );
}

function requiredString(
    value: string | undefined,
    field: string
): string {
    if (typeof value !== "string" || value.length === 0) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be a non-empty string`
        );
    }
    return value;
}

router.get(
    "/merchant-rules",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const storeId = c.get("storeId")!;
        const [ruleSets, active] = await Promise.all([
            listMerchantRuleSets(c.get("db"), storeId),
            getActiveMerchantRuleSet(c.get("db"), storeId),
        ]);
        return c.json({ rule_sets: ruleSets, active });
    }
);

router.post(
    "/merchant-rules",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const ruleSet = await createMerchantRuleSet(
            c.get("db"),
            c.get("storeId")!,
            await readJsonObject<CreateMerchantRuleSetRequest>(c),
            c.get("session")?.user.id
        );
        return c.json({ merchant_rule_set: ruleSet }, 201);
    }
);

router.post(
    "/merchant-rules/simulate",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonObject<SimulateMerchantRulesRequest>(c);
        for (const key of Object.keys(body)) {
            if (!SIMULATE_KEYS.has(key)) {
                throw new CommerceError(
                    "invalid_data",
                    `body contains unknown field "${key}"`
                );
            }
        }

        const cartId = requiredString(body.cart_id, "cart_id");
        const hasRules = body.rules !== undefined;
        const hasRuleSetId = body.rule_set_id !== undefined;
        if (hasRules === hasRuleSetId) {
            throw new CommerceError(
                "invalid_data",
                "Provide exactly one of rules or rule_set_id"
            );
        }

        let rules: MerchantRule[];
        let ruleSetId: string | null = null;
        if (hasRuleSetId) {
            ruleSetId = requiredString(body.rule_set_id, "rule_set_id");
            const stored = await getMerchantRuleSet(
                c.get("db"),
                c.get("storeId")!,
                ruleSetId
            );
            rules = parseMerchantRuleList({ rules: stored.rules });
        } else {
            rules = parseMerchantRuleList({ rules: body.rules });
        }

        // Loading through the store-scoped cart service also proves the cart
        // belongs to the store behind x-store-id.
        const cart = await getCartForStore(
            c.get("db"),
            c.get("storeId")!,
            cartId
        );
        const evaluation = evaluateMerchantRules(rules, cart);

        let adjusted: CartDTO;
        try {
            adjusted = applyCartAdjustments(cart, evaluation.adjustments);
        } catch (error) {
            if (isCommerceError(error) && error.type === "invalid_data") {
                throw new CommerceError(
                    "invalid_data",
                    error.message,
                    "merchant_rules_invalid"
                );
            }
            throw error;
        }

        return c.json({
            cart_id: cart.id,
            rule_set_id: ruleSetId,
            currency_code: cart.currency_code,
            adjustments: evaluation.adjustments,
            block: evaluation.block ?? null,
            matched: evaluation.matched,
            dropped: evaluation.dropped,
            totals: pickTotals(adjusted),
            original_totals: pickTotals(cart),
        });
    }
);

router.post(
    "/merchant-rules/:id/activate",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const ruleSet = await activateMerchantRuleSet(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.get("session")?.user.id
        );
        return c.json({ merchant_rule_set: ruleSet });
    }
);

router.delete(
    "/merchant-rules/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const ruleSet = await archiveMerchantRuleSet(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.get("session")?.user.id
        );
        return c.json({ merchant_rule_set: ruleSet });
    }
);

export { router };
