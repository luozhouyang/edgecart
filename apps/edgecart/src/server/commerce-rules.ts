import { CommerceError, applyCartAdjustments, getCartForStore, isCommerceError } from "@edgecart/commerce";
import type { CartDTO, CartTotalsDTO, CheckoutRule, CommerceRuleKind, DiscountRule } from "@edgecart/contract";
import {
  activateCommerceRuleSet,
  archiveCommerceRuleSet,
  createCommerceRuleSet,
  evaluateCheckoutRules,
  evaluateDiscountRules,
  getActiveCommerceRuleSet,
  getCommerceRuleSet,
  listCommerceRuleSets,
} from "@edgecart/commerce-rules";
import { readJsonObjectWithSchema } from "@/server/http";
import {
  createCheckoutRuleSetSchema,
  createDiscountRuleSetSchema,
  simulateCheckoutRulesSchema,
  simulateDiscountRulesSchema,
} from "@edgecart/api-schemas";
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

function createRulesRoutes(kind: CommerceRuleKind) {
  const basePath = kind === "discount" ? "/discount-rules" : "/checkout-rules";

  router.get(
    basePath,
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
      const storeId = c.get("storeId")!;
      const [ruleSets, active] = await Promise.all([
        listCommerceRuleSets(c.get("db"), storeId, kind),
        getActiveCommerceRuleSet(c.get("db"), storeId, kind),
      ]);
      return c.json({ ruleSets, active });
    }
  );

  router.post(
    basePath,
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
      const input =
        kind === "discount"
          ? await readJsonObjectWithSchema(c, createDiscountRuleSetSchema)
          : await readJsonObjectWithSchema(c, createCheckoutRuleSetSchema);
      const ruleSet = await createCommerceRuleSet(
        c.get("db"),
        c.get("storeId")!,
        kind,
        input,
        c.get("session")?.user.id
      );
      return c.json({ commerceRuleSet: ruleSet }, 201);
    }
  );

  router.post(
    `${basePath}/simulate`,
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
      const body =
        kind === "discount"
          ? await readJsonObjectWithSchema(c, simulateDiscountRulesSchema)
          : await readJsonObjectWithSchema(c, simulateCheckoutRulesSchema);
      const cartId = body.cartId;

      let rules: DiscountRule[] | CheckoutRule[];
      let ruleSetId: string | null = null;
      if (body.ruleSetId !== undefined) {
        ruleSetId = body.ruleSetId;
        const stored = await getCommerceRuleSet(
          c.get("db"),
          c.get("storeId")!,
          kind,
          ruleSetId
        );
        rules =
          kind === "discount"
            ? (stored.rules as DiscountRule[])
            : (stored.rules as CheckoutRule[]);
      } else {
        rules = (body.rules ?? []) as DiscountRule[] | CheckoutRule[];
      }

      // Loading through the store-scoped cart service also proves the cart
      // belongs to the store behind x-store-id.
      const cart = await getCartForStore(
        c.get("db"),
        c.get("storeId")!,
        cartId
      );

      if (kind === "discount") {
        const evaluation = evaluateDiscountRules(
          rules as DiscountRule[],
          cart
        );
        let adjusted: CartDTO;
        try {
          adjusted = applyCartAdjustments(cart, evaluation.adjustments);
        } catch (error) {
          if (isCommerceError(error) && error.type === "invalid_data") {
            throw new CommerceError(
              "invalid_data",
              error.message,
              "commerce_rules_invalid"
            );
          }
          throw error;
        }
        return c.json({
          cartId: cart.id,
          ruleSetId,
          kind,
          currencyCode: cart.currencyCode,
          adjustments: evaluation.adjustments,
          block: null,
          matched: evaluation.matched,
          dropped: evaluation.dropped,
          totals: pickTotals(adjusted),
          originalTotals: pickTotals(cart),
        });
      }

      const evaluation = evaluateCheckoutRules(
        rules as CheckoutRule[],
        cart
      );
      return c.json({
        cartId: cart.id,
        ruleSetId,
        kind,
        currencyCode: cart.currencyCode,
        adjustments: [],
        block: evaluation.block ?? null,
        matched: evaluation.matched,
        dropped: evaluation.dropped,
        totals: pickTotals(cart),
        originalTotals: pickTotals(cart),
      });
    }
  );

  router.post(
    `${basePath}/:id/activate`,
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
      const ruleSet = await activateCommerceRuleSet(
        c.get("db"),
        c.get("storeId")!,
        kind,
        c.req.param("id"),
        c.get("session")?.user.id
      );
      return c.json({ commerceRuleSet: ruleSet });
    }
  );

  router.delete(
    `${basePath}/:id`,
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
      const ruleSet = await archiveCommerceRuleSet(
        c.get("db"),
        c.get("storeId")!,
        kind,
        c.req.param("id"),
        c.get("session")?.user.id
      );
      return c.json({ commerceRuleSet: ruleSet });
    }
  );
}

createRulesRoutes("discount");
createRulesRoutes("checkout");

export { router };
