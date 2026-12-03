import {
    CommerceError,
    applyCartAdjustments,
    isCommerceError,
    type CartDTO,
    type CommerceDatabase,
    type HostCartAdjustment,
    type MerchantRuleSetDTO,
} from "@edgecart/commerce";
import {
    evaluateMerchantRules,
    getActiveMerchantRuleSet,
    parseMerchantRuleList,
    type MerchantRuleEvaluation,
} from "@edgecart/merchant-rules";
import { env as workerEnv } from "cloudflare:workers";

/**
 * `app.request()` in tests does not populate `c.env`; the Workers module
 * scope exposes the same bindings there.
 */
function bindings(env: CloudflareEnv | undefined): CloudflareEnv {
    return env ?? (workerEnv as unknown as CloudflareEnv);
}

interface PluginHookValue {
    adjustments?: unknown;
    allow?: unknown;
    reason?: unknown;
}

interface PluginHookEnvelope {
    value?: PluginHookValue;
}

/**
 * The cart payload plugins see. Addresses and email are deliberately omitted:
 * a discount hook does not need PII, and plugins must not receive data their
 * declared capabilities do not cover.
 */
function cartHookPayload(cart: CartDTO) {
    return {
        cart_id: cart.id,
        customer_id: cart.customer_id,
        currency_code: cart.currency_code,
        items: cart.items.map((item) => ({
            id: item.id,
            product_id: item.product_id,
            variant_id: item.variant_id,
            quantity: item.quantity,
            unit_price: item.unit_price,
            subtotal: item.subtotal,
            total: item.total,
            is_discountable: item.is_discountable,
            metadata: item.metadata,
        })),
        shipping_methods: cart.shipping_methods.map((method) => ({
            id: method.id,
            shipping_option_id: method.shipping_option_id,
            amount: method.amount,
        })),
        subtotal: cart.subtotal,
        total: cart.total,
    };
}

function valueOf(result: unknown): PluginHookValue {
    const envelope = result as PluginHookEnvelope | null;
    if (
        !envelope ||
        typeof envelope !== "object" ||
        typeof envelope.value !== "object" ||
        envelope.value === null
    ) {
        throw new CommerceError(
            "conflict",
            "Plugin hook returned an invalid response",
            "plugin_hook_failed"
        );
    }
    return envelope.value;
}

/**
 * Applies the active merchant rule set to a cart for display.
 *
 * Merchant rules run before plugin hooks so plugins see the merchant-adjusted
 * cart and their own cumulative bound includes merchant discounts. A checkout
 * block is intentionally ignored here: cart display still shows discounts and
 * only `validateMerchantCheckout` enforces the block.
 *
 * A missing rule set is a no-op. Corrupted storage is logged and skipped so a
 * cart read never fails because of merchant configuration; checkout fails
 * closed separately in `validateMerchantCheckout`.
 */
export async function applyMerchantCartHooks(
    db: CommerceDatabase,
    input: { storeId: string; cart: CartDTO }
): Promise<CartDTO> {
    try {
        const active = await getActiveMerchantRuleSet(db, input.storeId);
        if (!active) {
            return input.cart;
        }
        const rules = parseMerchantRuleList({ rules: active.rules });
        const evaluation = evaluateMerchantRules(rules, input.cart);
        return applyCartAdjustments(input.cart, evaluation.adjustments);
    } catch (error) {
        console.error(
            "Skipping merchant rules on cart read",
            input.storeId,
            error
        );
        return input.cart;
    }
}

/**
 * Fail-closed merchant policy for checkout. Missing rules allow checkout.
 * Corrupted rules, an evaluation that cannot be applied, or a matching
 * `block_checkout` rule all reject the checkout with a conflict before any
 * order, reservation or payment side effect is written.
 */
export async function validateMerchantCheckout(
    db: CommerceDatabase,
    input: { storeId: string; cart: CartDTO }
): Promise<void> {
    let active: MerchantRuleSetDTO | null;
    try {
        active = await getActiveMerchantRuleSet(db, input.storeId);
    } catch (error) {
        console.error(
            "Could not load merchant rules for checkout",
            input.storeId,
            error
        );
        throw new CommerceError(
            "conflict",
            "Merchant rules could not be loaded",
            "merchant_rules_invalid"
        );
    }
    if (!active) {
        return;
    }

    let evaluation: MerchantRuleEvaluation;
    try {
        const rules = parseMerchantRuleList({ rules: active.rules });
        evaluation = evaluateMerchantRules(rules, input.cart);
        // Run the same cumulative validator the cart overlay uses, so a rule
        // set that cannot be applied never reaches order creation.
        applyCartAdjustments(input.cart, evaluation.adjustments);
    } catch (error) {
        console.error(
            "Could not evaluate merchant rules for checkout",
            input.storeId,
            error
        );
        throw new CommerceError(
            "conflict",
            "Merchant rules could not be evaluated",
            "merchant_rules_invalid"
        );
    }

    if (evaluation.block) {
        throw new CommerceError(
            "conflict",
            evaluation.block.reason,
            "merchant_checkout_blocked"
        );
    }
}

/**
 * Runs `cart:calculate` and applies the returned adjustments through the
 * host's final validator. Merchant rules apply first, then plugin
 * adjustments see the resulting cart. With no kernel bound the merchant
 * overlay is still returned, so local and test environments work without the
 * plugin Worker.
 */
export async function applyPluginCartHooks(
    env: CloudflareEnv | undefined,
    input: {
        db: CommerceDatabase;
        storeId: string;
        requestId?: string;
        actor?: { type: "admin" | "customer" | "system"; id?: string };
        cart: CartDTO;
    }
): Promise<CartDTO> {
    const cart = await applyMerchantCartHooks(input.db, {
        storeId: input.storeId,
        cart: input.cart,
    });
    const runtime = bindings(env);
    if (!runtime.PLUGIN_KERNEL) {
        return cart;
    }
    const result = await runtime.PLUGIN_KERNEL.invokeHook({
        storeId: input.storeId,
        hook: "cart:calculate",
        payload: cartHookPayload(cart),
        context: {
            requestId: input.requestId ?? crypto.randomUUID(),
            currency: cart.currency_code,
            ...(input.actor ? { actor: input.actor } : {}),
        },
    });
    const value = valueOf(result);
    if (!Array.isArray(value.adjustments)) {
        throw new CommerceError(
            "conflict",
            "Plugin cart hook returned an invalid response",
            "plugin_hook_failed"
        );
    }
    try {
        return applyCartAdjustments(
            cart,
            value.adjustments as HostCartAdjustment[]
        );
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
    env: CloudflareEnv | undefined,
    input: {
        storeId: string;
        requestId?: string;
        actor?: { type: "admin" | "customer" | "system"; id?: string };
        cart: CartDTO;
    }
): Promise<void> {
    const runtime = bindings(env);
    if (!runtime.PLUGIN_KERNEL) {
        return;
    }
    const result = await runtime.PLUGIN_KERNEL.invokeHook({
        storeId: input.storeId,
        hook: "checkout:validate",
        payload: cartHookPayload(input.cart),
        context: {
            requestId: input.requestId ?? crypto.randomUUID(),
            currency: input.cart.currency_code,
            ...(input.actor ? { actor: input.actor } : {}),
        },
    });
    const value = valueOf(result);
    if (typeof value.allow !== "boolean") {
        throw new CommerceError(
            "conflict",
            "Plugin checkout policy returned an invalid response",
            "plugin_hook_failed"
        );
    }
    if (!value.allow) {
        throw new CommerceError(
            "conflict",
            typeof value.reason === "string" && value.reason.length > 0
                ? value.reason
                : "Checkout was blocked by a plugin",
            "plugin_checkout_blocked"
        );
    }
}
