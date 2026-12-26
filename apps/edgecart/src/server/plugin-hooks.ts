import { CommerceError, applyCartAdjustments, isCommerceError, type CommerceDatabase } from "@edgecart/commerce";
import type { CartDTO, CheckoutRule, DiscountRule } from "@edgecart/contract";
import {
    evaluateCheckoutRules,
    evaluateDiscountRules,
    getActiveCommerceRuleSet,
} from "@edgecart/commerce-rules";
import type {
    CartHookPayload,
    PluginHookContextInput,
} from "@edgecart/plugin-runtime";
import { pluginKernel } from "@/server/bindings";

/**
 * The cart payload plugins see. Addresses and email are deliberately omitted:
 * a discount hook does not need PII, and plugins must not receive data their
 * declared capabilities do not cover.
 */
function cartHookPayload(cart: CartDTO): CartHookPayload {
    return {
        cart_id: cart.id,
        customer_id: cart.customerId,
        currency_code: cart.currencyCode,
        items: cart.items.map((item) => ({
            id: item.id,
            product_id: item.productId,
            variant_id: item.variantId,
            quantity: item.quantity,
            unit_price: item.unitPrice,
            subtotal: item.subtotal,
            total: item.total,
            is_discountable: item.isDiscountable,
        })),
        shipping_methods: cart.shippingMethods.map((method) => ({
            id: method.id,
            shipping_option_id: method.shippingOptionId,
            amount: method.amount,
        })),
        subtotal: cart.subtotal,
        total: cart.total,
    };
}

/**
 * Applies the active discount rule set to a cart for display.
 *
 * Discount rules run before plugin hooks so plugins see the discounted cart
 * and their own cumulative bound includes discount-rule adjustments. Checkout
 * block rules are intentionally ignored here: cart display still shows
 * discounts and only `validateCommerceCheckout` enforces checkout blocks.
 *
 * A missing discount rule set is a no-op. Corrupted storage is logged and
 * skipped so a cart read never fails because of rules; checkout fails closed
 * separately in `validateCommerceCheckout`.
 */
export async function applyDiscountCartHooks(
    db: CommerceDatabase,
    input: { storeId: string; cart: CartDTO }
): Promise<CartDTO> {
    try {
        const active = await getActiveCommerceRuleSet(
            db,
            input.storeId,
            "discount"
        );
        if (!active) {
            return input.cart;
        }
        const evaluation = evaluateDiscountRules(
            active.rules as DiscountRule[],
            input.cart
        );
        return applyCartAdjustments(input.cart, evaluation.adjustments);
    } catch (error) {
        console.error(
            "Skipping discount rules on cart read",
            input.storeId,
            error
        );
        return input.cart;
    }
}

/**
 * Fail-closed commerce policy for checkout. Missing rules allow checkout.
 * Corrupted discount or checkout rules, a discount evaluation that cannot be
 * applied, or a matching `block_checkout` rule all reject the checkout with a
 * conflict before any order, reservation or payment side effect is written.
 */
export async function validateCommerceCheckout(
    db: CommerceDatabase,
    input: { storeId: string; cart: CartDTO }
): Promise<void> {
    let activeDiscount;
    try {
        activeDiscount = await getActiveCommerceRuleSet(
            db,
            input.storeId,
            "discount"
        );
    } catch (error) {
        console.error(
            "Could not load discount rules for checkout",
            input.storeId,
            error
        );
        throw new CommerceError(
            "conflict",
            "Discount rules could not be loaded",
            "commerce_rules_invalid"
        );
    }
    if (activeDiscount) {
        try {
            const evaluation = evaluateDiscountRules(
                activeDiscount.rules as DiscountRule[],
                input.cart
            );
            // Run the same cumulative validator the cart overlay uses, so a
            // discount rule set that cannot be applied never reaches order
            // creation.
            applyCartAdjustments(input.cart, evaluation.adjustments);
        } catch (error) {
            console.error(
                "Could not evaluate discount rules for checkout",
                input.storeId,
                error
            );
            throw new CommerceError(
                "conflict",
                "Discount rules could not be evaluated",
                "commerce_rules_invalid"
            );
        }
    }

    let activeCheckout;
    try {
        activeCheckout = await getActiveCommerceRuleSet(
            db,
            input.storeId,
            "checkout"
        );
    } catch (error) {
        console.error(
            "Could not load checkout rules for checkout",
            input.storeId,
            error
        );
        throw new CommerceError(
            "conflict",
            "Checkout rules could not be loaded",
            "commerce_rules_invalid"
        );
    }
    if (!activeCheckout) {
        return;
    }

    let evaluation;
    try {
        evaluation = evaluateCheckoutRules(
            activeCheckout.rules as CheckoutRule[],
            input.cart
        );
    } catch (error) {
        console.error(
            "Could not evaluate checkout rules for checkout",
            input.storeId,
            error
        );
        throw new CommerceError(
            "conflict",
            "Checkout rules could not be evaluated",
            "commerce_rules_invalid"
        );
    }

    if (evaluation.block) {
        throw new CommerceError(
            "conflict",
            evaluation.block.reason,
            "checkout_rules_blocked"
        );
    }
}

/**
 * Runs `cart:calculate` and applies the returned adjustments through the
 * host's final validator. Discount rules apply first, then plugin
 * adjustments see the resulting cart. With no kernel bound the discount
 * overlay is still returned, so local and test environments work without the
 * plugin Worker.
 */
export async function applyPluginCartHooks(
    env: Env | undefined,
    input: {
        db: CommerceDatabase;
        storeId: string;
        requestId?: string;
        actor?: { type: "admin" | "customer" | "system"; id?: string };
        cart: CartDTO;
    }
): Promise<CartDTO> {
    const cart = await applyDiscountCartHooks(input.db, {
        storeId: input.storeId,
        cart: input.cart,
    });
    const kernel = pluginKernel(env);
    if (!kernel) {
        return cart;
    }
    const context: PluginHookContextInput = {
        requestId: input.requestId ?? crypto.randomUUID(),
        currency: cart.currencyCode,
        ...(input.actor ? { actor: input.actor } : {}),
    };
    try {
        const adjustments = await kernel.invokeCartCalculate({
            storeId: input.storeId,
            payload: cartHookPayload(cart),
            context,
        });
        return applyCartAdjustments(cart, adjustments);
    } catch (error) {
        if (isCommerceError(error) && error.type === "invalid_data") {
            throw new CommerceError(
                "conflict",
                error.message,
                "plugin_hook_failed"
            );
        }
        throw error;
    }
}

/**
 * Runs the fail-closed `checkout:validate` policy. A missing kernel means no
 * policy plugins are installed; a bound kernel that cannot answer fails the
 * checkout rather than silently allowing it.
 */
export async function validatePluginCheckout(
    env: Env | undefined,
    input: {
        storeId: string;
        requestId?: string;
        actor?: { type: "admin" | "customer" | "system"; id?: string };
        cart: CartDTO;
    }
): Promise<void> {
    const kernel = pluginKernel(env);
    if (!kernel) {
        return;
    }
    const decision = await kernel.invokeCheckoutValidate({
        storeId: input.storeId,
        payload: cartHookPayload(input.cart),
        context: {
            requestId: input.requestId ?? crypto.randomUUID(),
            currency: input.cart.currencyCode,
            ...(input.actor ? { actor: input.actor } : {}),
        },
    });
    if (!decision.allow) {
        throw new CommerceError(
            "conflict",
            decision.reason && decision.reason.length > 0
                ? decision.reason
                : "Checkout was blocked by a plugin",
            "plugin_checkout_blocked"
        );
    }
}
