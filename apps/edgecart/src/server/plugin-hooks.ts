import {
    CommerceError,
    applyCartAdjustments,
    isCommerceError,
    type CartDTO,
    type HostCartAdjustment,
} from "@edgecart/commerce";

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
 * Runs `cart:calculate` and applies the returned adjustments through the
 * host's final validator. With no kernel bound the cart is returned as-is,
 * so local and test environments work without the plugin Worker.
 */
export async function applyPluginCartHooks(
    env: CloudflareEnv,
    input: {
        storeId: string;
        requestId?: string;
        actor?: { type: "admin" | "customer" | "system"; id?: string };
        cart: CartDTO;
    }
): Promise<CartDTO> {
    if (!env.PLUGIN_KERNEL) {
        return input.cart;
    }
    const result = await env.PLUGIN_KERNEL.invokeHook({
        storeId: input.storeId,
        hook: "cart:calculate",
        payload: cartHookPayload(input.cart),
        context: {
            requestId: input.requestId ?? crypto.randomUUID(),
            currency: input.cart.currency_code,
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
            input.cart,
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
    env: CloudflareEnv,
    input: {
        storeId: string;
        requestId?: string;
        actor?: { type: "admin" | "customer" | "system"; id?: string };
        cart: CartDTO;
    }
): Promise<void> {
    if (!env.PLUGIN_KERNEL) {
        return;
    }
    const result = await env.PLUGIN_KERNEL.invokeHook({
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
