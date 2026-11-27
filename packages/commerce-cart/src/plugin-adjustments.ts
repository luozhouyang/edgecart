import {
  CommerceError,
  computeAggregateTotals,
  computeAmountTotals,
  type CartAdjustmentDTO,
  type CartDTO,
  type CartLineItemDTO,
  type CartShippingMethodDTO,
} from "@edgecart/commerce-core";

/**
 * Adjustment shape a plugin may return from `cart:calculate`. The kernel
 * validates the wire shape; this host-side layer is the final authority: it
 * checks currency, targets, discountable lines, and amount bounds, then
 * recomputes every total from the line values rather than trusting a plugin
 * supplied total.
 */
export const HOST_CART_ADJUSTMENT_KINDS = [
  "line_discount",
  "order_discount",
  "shipping_discount",
] as const;
export type HostCartAdjustmentKind =
  (typeof HOST_CART_ADJUSTMENT_KINDS)[number];

export interface HostCartAdjustment {
  kind: HostCartAdjustmentKind;
  targetId?: string;
  code?: string;
  message?: string;
  amount: { currency: string; minorUnits: number };
}

function invalid(message: string): never {
  throw new CommerceError("invalid_data", message);
}

function lineRemainingBase(item: CartLineItemDTO): number {
  const discount = item.adjustments.reduce(
    (sum, adjustment) => sum + adjustment.amount,
    0
  );
  return Math.max(0, item.subtotal - discount);
}

function shippingRemainingBase(method: CartShippingMethodDTO): number {
  const discount = method.adjustments.reduce(
    (sum, adjustment) => sum + adjustment.amount,
    0
  );
  return Math.max(0, method.amount - discount);
}

function toAdjustment(
  item: CartLineItemDTO | CartShippingMethodDTO,
  adjustment: HostCartAdjustment,
  amount: number,
  sequence: number
): CartAdjustmentDTO {
  return {
    // Presentational id; the order pipeline assigns durable ids later.
    id: `plugin_adjustment_${sequence}`,
    code: adjustment.code ?? "plugin",
    promotion_id: null,
    amount,
    is_tax_inclusive: item.is_tax_inclusive,
    description: adjustment.message ?? null,
    provider_id: "plugin",
  };
}

/**
 * Applies plugin adjustments and recomputes line, shipping and cart totals.
 * Tax lines keep their existing rates; tax is recomputed on the discounted
 * taxable amount, matching how promotions are accounted.
 */
export function applyCartAdjustments(
  cart: CartDTO,
  adjustments: HostCartAdjustment[]
): CartDTO {
  if (adjustments.length === 0) {
    return cart;
  }

  const itemsById = new Map(cart.items.map((item) => [item.id, item]));
  const methodsById = new Map(
    cart.shipping_methods.map((method) => [method.id, method])
  );
  const itemAdjustments = new Map<string, CartAdjustmentDTO[]>();
  const methodAdjustments = new Map<string, CartAdjustmentDTO[]>();
  // Plugin adjustments are validated cumulatively: two plugins cannot each
  // discount 60% of the same line.
  const itemAllocated = new Map<string, number>();
  const methodAllocated = new Map<string, number>();
  let sequence = 0;

  const itemAvailable = (item: CartLineItemDTO): number =>
    Math.max(
      0,
      lineRemainingBase(item) - (itemAllocated.get(item.id) ?? 0)
    );
  const methodAvailable = (method: CartShippingMethodDTO): number =>
    Math.max(
      0,
      shippingRemainingBase(method) - (methodAllocated.get(method.id) ?? 0)
    );

  const pushItem = (
    item: CartLineItemDTO,
    adjustment: HostCartAdjustment,
    amount: number
  ): void => {
    const list = itemAdjustments.get(item.id) ?? [];
    list.push(toAdjustment(item, adjustment, amount, sequence++));
    itemAdjustments.set(item.id, list);
    itemAllocated.set(
      item.id,
      (itemAllocated.get(item.id) ?? 0) + amount
    );
  };
  const pushMethod = (
    method: CartShippingMethodDTO,
    adjustment: HostCartAdjustment,
    amount: number
  ): void => {
    const list = methodAdjustments.get(method.id) ?? [];
    list.push(toAdjustment(method, adjustment, amount, sequence++));
    methodAdjustments.set(method.id, list);
    methodAllocated.set(
      method.id,
      (methodAllocated.get(method.id) ?? 0) + amount
    );
  };

  for (const adjustment of adjustments) {
    const amount = adjustment.amount?.minorUnits;
    if (
      !adjustment.amount ||
      adjustment.amount.currency !== cart.currency_code
    ) {
      invalid("Plugin adjustment currency does not match the cart");
    }
    if (
      typeof amount !== "number" ||
      !Number.isInteger(amount) ||
      amount <= 0
    ) {
      invalid("Plugin adjustment amount must be a positive integer");
    }

    switch (adjustment.kind) {
      case "line_discount": {
        const target = adjustment.targetId
          ? itemsById.get(adjustment.targetId)
          : undefined;
        if (!target) {
          invalid("Plugin line discount target is not in the cart");
        }
        if (!target.is_discountable) {
          invalid("Plugin line discount targets a non-discountable line");
        }
        if (amount > itemAvailable(target)) {
          invalid("Plugin line discount exceeds the line subtotal");
        }
        pushItem(target, adjustment, amount);
        break;
      }
      case "shipping_discount": {
        const target = adjustment.targetId
          ? methodsById.get(adjustment.targetId)
          : undefined;
        if (!target) {
          invalid("Plugin shipping discount target is not in the cart");
        }
        if (amount > methodAvailable(target)) {
          invalid("Plugin shipping discount exceeds the shipping amount");
        }
        pushMethod(target, adjustment, amount);
        break;
      }
      case "order_discount": {
        if (adjustment.targetId) {
          invalid("Order discounts must not set a target");
        }
        const discountable = cart.items.filter(
          (item) => item.is_discountable && itemAvailable(item) > 0
        );
        const totalBase = discountable.reduce(
          (sum, item) => sum + itemAvailable(item),
          0
        );
        if (totalBase <= 0) {
          invalid("Plugin order discount has no discountable amount");
        }
        if (amount > totalBase) {
          invalid("Plugin order discount exceeds the cart subtotal");
        }

        // Proportional distribution, then hand the rounding remainder to
        // lines with capacity, so the applied sum is exactly the plugin
        // amount and no line goes negative.
        const shares = discountable.map((item) =>
          Math.min(
            itemAvailable(item),
            Math.floor((amount * itemAvailable(item)) / totalBase)
          )
        );
        let remaining = amount - shares.reduce((sum, share) => sum + share, 0);
        for (let index = 0; index < discountable.length && remaining > 0; index += 1) {
          const item = discountable[index];
          const capacity = itemAvailable(item) - shares[index];
          const extra = Math.min(capacity, remaining);
          shares[index] += extra;
          remaining -= extra;
        }
        if (remaining !== 0) {
          invalid("Plugin order discount could not be distributed");
        }
        discountable.forEach((item, index) => {
          if (shares[index] > 0) {
            pushItem(item, adjustment, shares[index]);
          }
        });
        break;
      }
      default:
        invalid("Unsupported plugin adjustment kind");
    }
  }

  const items = cart.items.map((item) => {
    const pluginAdjustments = itemAdjustments.get(item.id);
    if (!pluginAdjustments) {
      return item;
    }
    const combined = [...item.adjustments, ...pluginAdjustments];
    return {
      ...item,
      ...computeAmountTotals({
        unitAmount: item.unit_price,
        quantity: item.quantity,
        isTaxInclusive: item.is_tax_inclusive,
        adjustments: combined,
        taxLines: item.tax_lines,
      }),
      adjustments: combined,
    };
  });

  const shippingMethods = cart.shipping_methods.map((method) => {
    const pluginAdjustments = methodAdjustments.get(method.id);
    if (!pluginAdjustments) {
      return method;
    }
    const combined = [...method.adjustments, ...pluginAdjustments];
    return {
      ...method,
      ...computeAmountTotals({
        unitAmount: method.amount,
        quantity: 1,
        isTaxInclusive: method.is_tax_inclusive,
        adjustments: combined,
        taxLines: method.tax_lines,
      }),
      adjustments: combined,
    };
  });

  return {
    ...cart,
    items,
    shipping_methods: shippingMethods,
    ...computeAggregateTotals(items, shippingMethods),
  };
}
