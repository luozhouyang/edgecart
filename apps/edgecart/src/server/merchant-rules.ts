import { CommerceError, applyCartAdjustments, getCartForStore, isCommerceError } from "@edgecart/commerce";
import type { CartDTO, CartTotalsDTO, MerchantRule } from "@edgecart/contract";
import { activateMerchantRuleSet, archiveMerchantRuleSet, createMerchantRuleSet, evaluateMerchantRules, getActiveMerchantRuleSet, getMerchantRuleSet, listMerchantRuleSets } from "@edgecart/merchant-rules";
import { readJsonObjectWithSchema } from "@/server/http";
import { createMerchantRuleSetSchema, simulateMerchantRulesSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

const TOTALS_FIELDS = [
    "itemTotal",
    "itemSubtotal",
    "shippingTotal",
    "shippingSubtotal",
    "discountTotal",
    "taxTotal",
    "subtotal",
    "total",
] as const;

function pickTotals(totals: CartTotalsDTO) {
    return Object.fromEntries(
        TOTALS_FIELDS.map((field) => [field, totals[field]])
    );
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
        return c.json({ ruleSets: ruleSets, active });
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
            await readJsonObjectWithSchema(c, createMerchantRuleSetSchema),
            c.get("session")?.user.id
        );
        return c.json({ merchantRuleSet: ruleSet }, 201);
    }
);

router.post(
    "/merchant-rules/simulate",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonObjectWithSchema(c, simulateMerchantRulesSchema);
        const cartId = body.cartId;

        let rules: MerchantRule[];
        let ruleSetId: string | null = null;
        if (body.ruleSetId !== undefined) {
            ruleSetId = body.ruleSetId;
            const stored = await getMerchantRuleSet(
                c.get("db"),
                c.get("storeId")!,
                ruleSetId
            );
            rules = stored.rules;
        } else {
            rules = body.rules!;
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
            cartId: cart.id,
            ruleSetId: ruleSetId,
            currencyCode: cart.currencyCode,
            adjustments: evaluation.adjustments,
            block: evaluation.block ?? null,
            matched: evaluation.matched,
            dropped: evaluation.dropped,
            totals: pickTotals(adjusted),
            originalTotals: pickTotals(cart),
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
        return c.json({ merchantRuleSet: ruleSet });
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
        return c.json({ merchantRuleSet: ruleSet });
    }
);

export { router };
