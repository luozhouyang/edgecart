import { and, asc, eq, isNull } from "drizzle-orm";
import { CommerceError } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import { mergeMetadata, type Metadata } from "../common/metadata";
import {
  computeAggregateTotals,
  computeAmountTotals,
} from "../common/totals";
import {
  expectObject,
  optionalBoolean,
  optionalMetadata,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import {
  toCartDTO,
  toCartLineItemDTO,
  toCartShippingMethodDTO,
  type CartAddressRow,
  type CartDTO,
  type CartLineItemRow,
  type CartRow,
  type CartTaxLineDTO,
} from "../dto/cart";
import {
  product,
  productCollection,
  productOptionValue,
  productType,
  productVariant,
  productVariantOption,
} from "../schema/catalog";
import {
  cart,
  cartAddress,
  cartLineItem,
  cartShippingMethod,
} from "../schema/cart";
import { storeCurrency } from "../schema/store";
import { region } from "../schema/region";
import {
  shippingOption,
  shippingOptionPrice,
} from "../schema/fulfillment";
import { inventoryItem, productVariantInventoryItem } from "../schema/inventory";
import { assertCurrencyExists } from "./currency";
import { getCustomerById } from "./customer";
import { getCustomerGroupIdsForCustomer } from "./customer-group";
import { isProductVisibleInSalesChannels } from "./catalog";
import { resolvePriceForVariant } from "./pricing";
import {
  addPromotionToCartForStore,
  calculateCartPromotionsForStore,
  removePromotionFromCartForStore,
} from "./promotion";
import { calculateCartTaxLinesForStore } from "./tax";
import { assertSalesChannelsForStore } from "./sales-channels";

/**
 * Upper bound for a single cart line's quantity. Promotions and totals are
 * recalculated on every cart read, so unbounded line quantities would make
 * those reads disproportionately expensive.
 */
export const MAX_CART_LINE_QUANTITY = 10_000;

export async function createCartForStore(
  db: CommerceDatabase,
  storeId: string,
  allowedSalesChannelIds: string[],
  body: unknown
): Promise<CartDTO> {
  const input = parseCreateCartInput(body);

  if (input.customerId) {
    await getCustomerById(db, storeId, input.customerId);
  }

  const currencyCode = await resolveCartCurrency(
    db,
    storeId,
    input.regionId,
    input.currencyCode
  );
  const salesChannelId = await resolveCartSalesChannel(
    db,
    storeId,
    allowedSalesChannelIds,
    input.salesChannelId
  );

  const cartId = newId(ID_PREFIX.cart);

  await db.insert(cart).values({
    id: cartId,
    storeId,
    regionId: input.regionId ?? null,
    customerId: input.customerId ?? null,
    salesChannelId,
    email: input.email ? input.email.toLowerCase() : null,
    currencyCode,
    locale: input.locale ?? null,
    metadata: input.metadata ?? null,
  });

  return await getCartForStore(db, storeId, cartId);
}

export async function getCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string
): Promise<CartDTO> {
  const row = await getCartRow(db, storeId, cartId);

  const [
    itemRows,
    methodRows,
    shippingAddress,
    billingAddress,
    automaticTaxes,
  ] = await Promise.all([
    db
      .select()
      .from(cartLineItem)
      .where(
        and(
          eq(cartLineItem.storeId, storeId),
          eq(cartLineItem.cartId, cartId),
          isNull(cartLineItem.deletedAt)
        )
      )
      .orderBy(asc(cartLineItem.createdAt)),
    db
      .select()
      .from(cartShippingMethod)
      .where(
        and(
          eq(cartShippingMethod.storeId, storeId),
          eq(cartShippingMethod.cartId, cartId),
          isNull(cartShippingMethod.deletedAt)
        )
      )
      .orderBy(asc(cartShippingMethod.createdAt)),
    row.shippingAddressId
      ? getCartAddressRow(db, storeId, row.shippingAddressId)
      : Promise.resolve(null),
    row.billingAddressId
      ? getCartAddressRow(db, storeId, row.billingAddressId)
      : Promise.resolve(null),
    getRegionAutomaticTaxes(db, storeId, row.regionId),
  ]);

  // Tax and promotion calculations are independent of each other; both only
  // depend on the cart lines and shipping methods loaded above.
  const [computedTaxLines, computedPromotions] = await Promise.all([
    calculateCartTaxLinesForStore(
      db,
      storeId,
      {
        countryCode: shippingAddress?.countryCode ?? null,
        provinceCode: shippingAddress?.province ?? null,
      },
      itemRows.map((item) => ({
        id: item.id,
        productId: item.productId ?? null,
        productTypeId: item.productTypeId ?? null,
        variantId: item.variantId ?? null,
      })),
      methodRows.map((method) => ({
        id: method.id,
        shippingOptionId: method.shippingOptionId ?? null,
      })),
      { automaticTaxes }
    ),
    calculateCartPromotionsForStore(
      db,
      storeId,
      row,
      itemRows,
      methodRows
    ),
  ]);

  const items = itemRows.map((item) => {
    const computedTax = (computedTaxLines.items.get(item.id) ??
      []) as CartTaxLineDTO[];
    const computedAdjustments =
      computedPromotions.itemAdjustments.get(item.id) ?? [];
    return toCartLineItemDTO(
      item,
      computeAmountTotals({
        unitAmount: item.unitPrice,
        quantity: item.quantity,
        isTaxInclusive: item.isTaxInclusive,
        adjustments: computedAdjustments,
        taxLines: computedTax,
      }),
      [],
      [],
      computedTax,
      computedAdjustments
    );
  });

  const shippingMethods = methodRows.map((method) => {
    const computedTax = (computedTaxLines.shippingMethods.get(method.id) ??
      []) as CartTaxLineDTO[];
    const computedAdjustments =
      computedPromotions.shippingAdjustments.get(method.id) ?? [];
    return toCartShippingMethodDTO(
      method,
      computeAmountTotals({
        unitAmount: method.amount,
        quantity: 1,
        isTaxInclusive: method.isTaxInclusive,
        adjustments: computedAdjustments,
        taxLines: computedTax,
      }),
      [],
      [],
      computedTax,
      computedAdjustments
    );
  });

  const totals = computeAggregateTotals(items, shippingMethods);

  return toCartDTO(
    row,
    items,
    shippingMethods,
    totals,
    shippingAddress,
    billingAddress,
    computedPromotions.promotions
  );
}

export async function updateCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  body: unknown
): Promise<CartDTO> {
  const row = await getCartRow(db, storeId, cartId);
  assertCartOpen(row);
  const input = parseUpdateCartInput(body);

  const set: Record<string, unknown> = {};

  if (input.email !== undefined) {
    set.email = input.email ? input.email.toLowerCase() : null;
  }
  if (input.locale !== undefined) set.locale = input.locale;

  if (input.customerId !== undefined) {
    if (input.customerId) {
      await getCustomerById(db, storeId, input.customerId);
    }
    set.customerId = input.customerId;
  }

  if (input.regionId !== undefined) {
    if (input.regionId) {
      const nextRegion = await getRegionRow(db, storeId, input.regionId);
      if (
        nextRegion.currencyCode !== row.currencyCode &&
        (await hasLineItems(db, storeId, cartId))
      ) {
        throw new CommerceError(
          "conflict",
          "Cannot change currency of a cart that already has items"
        );
      }
      set.regionId = nextRegion.id;
      set.currencyCode = nextRegion.currencyCode;
    } else {
      set.regionId = null;
    }
  }

  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(row.metadata, input.metadata);
  }

  const statements: unknown[] = [];

  if (input.shippingAddress !== undefined) {
    if (input.shippingAddress === null) {
      set.shippingAddressId = null;
    } else {
      const addressId = await upsertCartAddress(
        db,
        storeId,
        row.shippingAddressId,
        row.customerId,
        input.shippingAddress,
        statements
      );
      set.shippingAddressId = addressId;
    }
  }

  if (input.billingAddress !== undefined) {
    if (input.billingAddress === null) {
      set.billingAddressId = null;
    } else {
      const addressId = await upsertCartAddress(
        db,
        storeId,
        row.billingAddressId,
        row.customerId,
        input.billingAddress,
        statements
      );
      set.billingAddressId = addressId;
    }
  }

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(cart)
        .set(set as never)
        .where(and(eq(cart.id, cartId), eq(cart.storeId, storeId)))
    );
  }

  if (statements.length > 0) {
    await db.batch(statements as never);
  }

  if (set.customerId !== undefined || set.regionId !== undefined) {
    const refreshed = await getCartRow(db, storeId, cartId);
    await repriceCartLinesForStore(db, storeId, refreshed);
  }

  return await getCartForStore(db, storeId, cartId);
}

export async function addLineItemToCart(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  body: unknown,
  options: { salesChannelIds?: readonly string[] } = {}
): Promise<CartDTO> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);
  const input = parseAddLineItemInput(body);

  const [variantRow] = await db
    .select({ variant: productVariant, product })
    .from(productVariant)
    .innerJoin(product, eq(product.id, productVariant.productId))
    .where(
      and(
        eq(productVariant.id, input.variantId),
        eq(productVariant.storeId, storeId),
        eq(product.storeId, storeId),
        isNull(productVariant.deletedAt),
        isNull(product.deletedAt)
      )
    )
    .limit(1);

  if (!variantRow) {
    throw new CommerceError("not_found", "Variant not found");
  }

  const { variant, product: productRow } = variantRow;

  if (productRow.status !== "published") {
    throw new CommerceError("invalid_data", "Product is not published");
  }

  if (
    options.salesChannelIds !== undefined &&
    !(await isProductVisibleInSalesChannels(
      db,
      productRow.id,
      options.salesChannelIds
    ))
  ) {
    // Hide out-of-channel variants instead of revealing that they exist.
    throw new CommerceError("not_found", "Variant not found");
  }

  const [existing] = await db
    .select()
    .from(cartLineItem)
    .where(
      and(
        eq(cartLineItem.storeId, storeId),
        eq(cartLineItem.cartId, cartId),
        eq(cartLineItem.variantId, variant.id),
        eq(cartLineItem.isCustomPrice, false),
        isNull(cartLineItem.deletedAt)
      )
    )
    .orderBy(asc(cartLineItem.createdAt))
    .limit(1);

  const quantity = existing
    ? existing.quantity + input.quantity
    : input.quantity;

  if (quantity > MAX_CART_LINE_QUANTITY) {
    throw new CommerceError(
      "invalid_data",
      `cart line quantity cannot exceed ${MAX_CART_LINE_QUANTITY}`
    );
  }

  // Quantity tiers live on the price list, so the unit price must be
  // re-resolved for the resulting line quantity, not just the new quantity.
  // Rule context comes from the cart: region, buyer identity, customer
  // groups, and the resulting line quantity. The resolved amount is
  // snapshotted onto the line; cart reads do not reprice existing lines.
  const customerGroupIds = cartRow.customerId
    ? await getCustomerGroupIdsForCustomer(
        db,
        storeId,
        cartRow.customerId
      )
    : [];
  const price = await resolvePriceForVariant(
    db,
    storeId,
    variant.id,
    cartRow.currencyCode,
    quantity,
    {
      context: {
        regionId: cartRow.regionId,
        customerId: cartRow.customerId,
        customerGroupIds,
        quantity,
      },
    }
  );

  if (!price) {
    throw new CommerceError(
      "invalid_data",
      `No price found for variant ${variant.id} in ${cartRow.currencyCode}`
    );
  }

  if (existing) {
    await db
      .update(cartLineItem)
      .set({ quantity, unitPrice: price.amount })
      .where(
        and(
          eq(cartLineItem.id, existing.id),
          eq(cartLineItem.storeId, storeId)
        )
      );
    return await getCartForStore(db, storeId, cartId);
  }

  const [optionValues, inventory] = await Promise.all([
    db
      .select({ value: productOptionValue })
      .from(productVariantOption)
      .innerJoin(
        productOptionValue,
        eq(productOptionValue.id, productVariantOption.optionValueId)
      )
      .where(
        and(
          eq(productVariantOption.variantId, variant.id),
          isNull(productOptionValue.deletedAt)
        )
      ),
    db
      .select({ requiresShipping: inventoryItem.requiresShipping })
      .from(productVariantInventoryItem)
      .innerJoin(
        inventoryItem,
        eq(inventoryItem.id, productVariantInventoryItem.inventoryItemId)
      )
      .where(
        and(
          eq(productVariantInventoryItem.variantId, variant.id),
          isNull(inventoryItem.deletedAt)
        )
      )
      .limit(1),
  ]);

  const [typeRow] = productRow.typeId
    ? await db
        .select({ value: productType.value })
        .from(productType)
        .where(eq(productType.id, productRow.typeId))
        .limit(1)
    : [];

  const [collectionRow] = productRow.collectionId
    ? await db
        .select({ title: productCollection.title })
        .from(productCollection)
        .where(eq(productCollection.id, productRow.collectionId))
        .limit(1)
    : [];

  await db.insert(cartLineItem).values({
    id: newId(ID_PREFIX.cartLineItem),
    storeId,
    cartId,
    title: productRow.title,
    subtitle: productRow.subtitle ?? null,
    thumbnail: variant.thumbnail ?? productRow.thumbnail ?? null,
    quantity: input.quantity,
    variantId: variant.id,
    productId: productRow.id,
    productTitle: productRow.title,
    productDescription: productRow.description ?? null,
    productSubtitle: productRow.subtitle ?? null,
    productType: typeRow?.value ?? null,
    productTypeId: productRow.typeId ?? null,
    productCollection: collectionRow?.title ?? null,
    productHandle: productRow.handle,
    variantSku: variant.sku ?? null,
    variantBarcode: variant.barcode ?? null,
    variantTitle: variant.title,
    variantOptionValues: optionValues.map((row) => ({
      id: row.value.id,
      option_id: row.value.optionId,
      value: row.value.value,
    })),
    requiresShipping: inventory[0]?.requiresShipping ?? true,
    isDiscountable: productRow.discountable,
    isGiftcard: productRow.isGiftcard,
    isTaxInclusive: false,
    isCustomPrice: false,
    compareAtUnitPrice: null,
    unitPrice: price.amount,
    metadata: input.metadata ?? null,
  });

  return await getCartForStore(db, storeId, cartId);
}

export async function updateCartLineItem(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  lineId: string,
  body: unknown
): Promise<CartDTO> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);
  const lineItem = await getLineItemRow(db, storeId, cartId, lineId);
  const input = parseUpdateLineItemInput(body);

  let unitPrice = lineItem.unitPrice;

  // Custom prices are merchant-provided and must survive quantity changes;
  // regular lines follow price-list quantity tiers and the cart's pricing
  // context (region, buyer, customer groups, and the new line quantity).
  if (!lineItem.isCustomPrice && lineItem.variantId) {
    const customerGroupIds = cartRow.customerId
      ? await getCustomerGroupIdsForCustomer(
          db,
          storeId,
          cartRow.customerId
        )
      : [];
    const price = await resolvePriceForVariant(
      db,
      storeId,
      lineItem.variantId,
      cartRow.currencyCode,
      input.quantity,
      {
        context: {
          regionId: cartRow.regionId,
          customerId: cartRow.customerId,
          customerGroupIds,
          quantity: input.quantity,
        },
      }
    );

    if (!price) {
      throw new CommerceError(
        "invalid_data",
        `No price found for variant ${lineItem.variantId} in ${cartRow.currencyCode}`
      );
    }

    unitPrice = price.amount;
  }

  await db
    .update(cartLineItem)
    .set({ quantity: input.quantity, unitPrice })
    .where(
      and(
        eq(cartLineItem.id, lineId),
        eq(cartLineItem.storeId, storeId),
        eq(cartLineItem.cartId, cartId)
      )
    );

  return await getCartForStore(db, storeId, cartId);
}

export async function deleteCartLineItem(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  lineId: string
): Promise<string> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);
  await getLineItemRow(db, storeId, cartId, lineId);

  await db
    .update(cartLineItem)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(cartLineItem.id, lineId),
        eq(cartLineItem.storeId, storeId),
        eq(cartLineItem.cartId, cartId)
      )
    );

  return lineId;
}

export async function addCartShippingMethod(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  body: unknown
): Promise<CartDTO> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);
  const input = parseShippingMethodInput(body);

  let name = input.name;
  let amount = input.amount;
  let shippingOptionData: Record<string, unknown> | null = null;

  if (input.shippingOptionId) {
    const [option] = await db
      .select()
      .from(shippingOption)
      .where(
        and(
          eq(shippingOption.id, input.shippingOptionId),
          eq(shippingOption.storeId, storeId),
          isNull(shippingOption.deletedAt)
        )
      )
      .limit(1);

    if (!option) {
      throw new CommerceError("not_found", "Shipping option not found");
    }

    const prices = await db
      .select()
      .from(shippingOptionPrice)
      .where(
        and(
          eq(shippingOptionPrice.storeId, storeId),
          eq(shippingOptionPrice.shippingOptionId, option.id)
        )
      );
    const price =
      prices.find(
        (row) =>
          row.regionId === cartRow.regionId &&
          row.currencyCode === cartRow.currencyCode
      ) ??
      prices.find(
        (row) =>
          row.regionId === null &&
          row.currencyCode === cartRow.currencyCode
      );

    if (!price) {
      throw new CommerceError(
        "invalid_data",
        "Shipping option has no price for the cart currency"
      );
    }

    name = name ?? option.name;
    amount = input.amount ?? price.amount;
    shippingOptionData = option.data ?? null;
  }

  if (name === undefined) {
    throw new CommerceError("invalid_data", "name is required");
  }
  if (amount === undefined) {
    throw new CommerceError("invalid_data", "amount is required");
  }

  await db.insert(cartShippingMethod).values({
    id: newId(ID_PREFIX.cartShippingMethod),
    storeId,
    cartId,
    name,
    description: input.description ?? null,
    amount,
    isTaxInclusive: input.isTaxInclusive,
    shippingOptionId: input.shippingOptionId ?? null,
    data: shippingOptionData,
    metadata: input.metadata ?? null,
  });

  return await getCartForStore(db, storeId, cartId);
}

export async function deleteCartShippingMethod(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  methodId: string
): Promise<string> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);

  const [method] = await db
    .select({ id: cartShippingMethod.id })
    .from(cartShippingMethod)
    .where(
      and(
        eq(cartShippingMethod.id, methodId),
        eq(cartShippingMethod.storeId, storeId),
        eq(cartShippingMethod.cartId, cartId),
        isNull(cartShippingMethod.deletedAt)
      )
    )
    .limit(1);

  if (!method) {
    throw new CommerceError("not_found", "Shipping method not found");
  }

  await db
    .update(cartShippingMethod)
    .set({ deletedAt: new Date() })
    .where(eq(cartShippingMethod.id, methodId));

  return methodId;
}

export async function applyCartPromotion(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  body: unknown
): Promise<CartDTO> {
  await addPromotionToCartForStore(db, storeId, cartId, body);
  return await getCartForStore(db, storeId, cartId);
}

export async function removeCartPromotion(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  promotionId: string
): Promise<CartDTO> {
  await removePromotionFromCartForStore(
    db,
    storeId,
    cartId,
    promotionId
  );
  return await getCartForStore(db, storeId, cartId);
}

export async function setCartCustomer(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  body: unknown
): Promise<CartDTO> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);
  const input = parseCartCustomerInput(body);

  const set: Record<string, unknown> = {};
  if (input.customerId !== undefined) {
    if (input.customerId) {
      const customerRow = await getCustomerById(
        db,
        storeId,
        input.customerId
      );
      set.customerId = customerRow.id;
      if (input.email === undefined && customerRow.email) {
        set.email = customerRow.email;
      }
    } else {
      set.customerId = null;
    }
  }
  if (input.email !== undefined) {
    set.email = input.email ? input.email.toLowerCase() : null;
  }

  if (Object.keys(set).length > 0) {
    await db
      .update(cart)
      .set(set as never)
      .where(and(eq(cart.id, cartId), eq(cart.storeId, storeId)));

    if (set.customerId !== undefined) {
      const refreshed = await getCartRow(db, storeId, cartId);
      await repriceCartLinesForStore(db, storeId, refreshed);
    }
  }

  return await getCartForStore(db, storeId, cartId);
}

/**
 * Re-resolves snapshotted line prices after the buyer or region changes, so
 * region/customer/customer-group price rules apply to lines added earlier.
 * Custom prices and lines whose variant no longer has an applicable price are
 * left untouched.
 */
async function repriceCartLinesForStore(
  db: CommerceDatabase,
  storeId: string,
  cartRow: CartRow
): Promise<void> {
  const lines = await db
    .select()
    .from(cartLineItem)
    .where(
      and(
        eq(cartLineItem.storeId, storeId),
        eq(cartLineItem.cartId, cartRow.id),
        eq(cartLineItem.isCustomPrice, false),
        isNull(cartLineItem.deletedAt)
      )
    );

  const linesWithVariants = lines.filter(
    (line) => line.variantId !== null
  ) as ((typeof lines)[number] & { variantId: string })[];
  if (linesWithVariants.length === 0) {
    return;
  }

  const customerGroupIds = cartRow.customerId
    ? await getCustomerGroupIdsForCustomer(
        db,
        storeId,
        cartRow.customerId
      )
    : [];

  const statements: unknown[] = [];
  for (const line of linesWithVariants) {
    const price = await resolvePriceForVariant(
      db,
      storeId,
      line.variantId,
      cartRow.currencyCode,
      line.quantity,
      {
        context: {
          regionId: cartRow.regionId,
          customerId: cartRow.customerId,
          customerGroupIds,
          quantity: line.quantity,
        },
      }
    );

    if (price && price.amount !== line.unitPrice) {
      statements.push(
        db
          .update(cartLineItem)
          .set({ unitPrice: price.amount })
          .where(
            and(
              eq(cartLineItem.id, line.id),
              eq(cartLineItem.storeId, storeId)
            )
          )
      );
    }
  }

  if (statements.length > 0) {
    await db.batch(statements as never);
  }
}

// ---------------------------------------------------------------------------
// totals
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

async function getCartRow(
  db: CommerceDatabase,
  storeId: string,
  cartId: string
): Promise<CartRow> {
  const [row] = await db
    .select()
    .from(cart)
    .where(
      and(
        eq(cart.id, cartId),
        eq(cart.storeId, storeId),
        isNull(cart.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Cart not found");
  }

  return row;
}

function assertCartOpen(row: CartRow): void {
  if (row.completedAt) {
    throw new CommerceError("conflict", "Cart is already completed");
  }
}

async function getLineItemRow(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  lineId: string
): Promise<CartLineItemRow> {
  const [row] = await db
    .select()
    .from(cartLineItem)
    .where(
      and(
        eq(cartLineItem.id, lineId),
        eq(cartLineItem.storeId, storeId),
        eq(cartLineItem.cartId, cartId),
        isNull(cartLineItem.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Line item not found");
  }

  return row;
}

async function getCartAddressRow(
  db: CommerceDatabase,
  storeId: string,
  addressId: string
): Promise<CartAddressRow | null> {
  const [row] = await db
    .select()
    .from(cartAddress)
    .where(
      and(
        eq(cartAddress.id, addressId),
        eq(cartAddress.storeId, storeId),
        isNull(cartAddress.deletedAt)
      )
    )
    .limit(1);

  return row ?? null;
}

/**
 * Reads the cart region's `automatic_taxes` flag. A cart without a region (or
 * whose region was removed) keeps the schema default of automatic taxes.
 */
async function getRegionAutomaticTaxes(
  db: CommerceDatabase,
  storeId: string,
  regionId: string | null
): Promise<boolean> {
  if (!regionId) {
    return true;
  }

  const [row] = await db
    .select({ automaticTaxes: region.automaticTaxes })
    .from(region)
    .where(
      and(
        eq(region.id, regionId),
        eq(region.storeId, storeId),
        isNull(region.deletedAt)
      )
    )
    .limit(1);

  return row?.automaticTaxes ?? true;
}

async function getRegionRow(
  db: CommerceDatabase,
  storeId: string,
  regionId: string
) {
  const [row] = await db
    .select()
    .from(region)
    .where(
      and(
        eq(region.id, regionId),
        eq(region.storeId, storeId),
        isNull(region.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("invalid_data", "Unknown region");
  }

  return row;
}

async function resolveCartCurrency(
  db: CommerceDatabase,
  storeId: string,
  regionId?: string,
  currencyCode?: string
): Promise<string> {
  if (regionId) {
    const regionRow = await getRegionRow(db, storeId, regionId);
    return regionRow.currencyCode;
  }

  if (currencyCode) {
    return await assertCurrencyExists(db, currencyCode);
  }

  const [defaultCurrency] = await db
    .select({ code: storeCurrency.currencyCode })
    .from(storeCurrency)
    .where(
      and(
        eq(storeCurrency.storeId, storeId),
        eq(storeCurrency.isDefault, true)
      )
    )
    .limit(1);

  if (defaultCurrency) {
    return defaultCurrency.code;
  }

  const [anyCurrency] = await db
    .select({ code: storeCurrency.currencyCode })
    .from(storeCurrency)
    .where(eq(storeCurrency.storeId, storeId))
    .limit(1);

  if (!anyCurrency) {
    throw new CommerceError(
      "invalid_data",
      "Store has no currency configured"
    );
  }

  return anyCurrency.code;
}

async function resolveCartSalesChannel(
  db: CommerceDatabase,
  storeId: string,
  allowedSalesChannelIds: string[],
  requestedId?: string
): Promise<string | null> {
  if (requestedId) {
    if (
      allowedSalesChannelIds.length > 0 &&
      !allowedSalesChannelIds.includes(requestedId)
    ) {
      throw new CommerceError(
        "unauthorized",
        "Sales channel is not allowed for this API key"
      );
    }
    await assertSalesChannelsForStore(db, storeId, [requestedId]);
    return requestedId;
  }

  return allowedSalesChannelIds[0] ?? null;
}

async function hasLineItems(
  db: CommerceDatabase,
  storeId: string,
  cartId: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: cartLineItem.id })
    .from(cartLineItem)
    .where(
      and(
        eq(cartLineItem.storeId, storeId),
        eq(cartLineItem.cartId, cartId),
        isNull(cartLineItem.deletedAt)
      )
    )
    .limit(1);

  return Boolean(row);
}

async function upsertCartAddress(
  db: CommerceDatabase,
  storeId: string,
  existingAddressId: string | null,
  customerId: string | null,
  address: CartAddressInput,
  statements: unknown[]
): Promise<string> {
  if (existingAddressId) {
    const [existing] = await db
      .select({ id: cartAddress.id })
      .from(cartAddress)
      .where(
        and(
          eq(cartAddress.id, existingAddressId),
          eq(cartAddress.storeId, storeId),
          isNull(cartAddress.deletedAt)
        )
      )
      .limit(1);

    if (existing) {
      statements.push(
        db
          .update(cartAddress)
          .set(address as never)
          .where(eq(cartAddress.id, existingAddressId))
      );
      return existingAddressId;
    }
  }

  const addressId = newId(ID_PREFIX.cartAddress);
  statements.push(
    db.insert(cartAddress).values({
      id: addressId,
      storeId,
      customerId,
      ...(address as object),
    } as never)
  );
  return addressId;
}

// ---------------------------------------------------------------------------
// parsers
// ---------------------------------------------------------------------------

interface CreateCartInput {
  regionId?: string;
  customerId?: string;
  email?: string;
  currencyCode?: string;
  locale?: string;
  salesChannelId?: string;
  metadata?: Metadata;
}

interface UpdateCartInput {
  email?: string | null;
  locale?: string | null;
  customerId?: string | null;
  regionId?: string | null;
  metadata?: Metadata;
  shippingAddress?: CartAddressInput | null;
  billingAddress?: CartAddressInput | null;
}

interface CartAddressInput {
  company?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  countryCode?: string | null;
  province?: string | null;
  postalCode?: string | null;
  phone?: string | null;
  metadata?: Metadata;
}

interface AddLineItemInput {
  variantId: string;
  quantity: number;
  metadata?: Metadata;
}

interface UpdateLineItemInput {
  quantity: number;
}

interface ShippingMethodInput {
  name?: string;
  description?: string;
  amount?: number;
  isTaxInclusive: boolean;
  shippingOptionId?: string;
  metadata?: Metadata;
}

interface CartCustomerInput {
  customerId?: string | null;
  email?: string | null;
}

function parseCreateCartInput(input: unknown): CreateCartInput {
  const body = expectObject(input);
  const metadata = optionalMetadata(body);

  return {
    ...(optionalString(body, "region_id", { maxLength: 64 }) !== undefined
      ? { regionId: optionalString(body, "region_id", { maxLength: 64 }) }
      : {}),
    ...(optionalString(body, "customer_id", { maxLength: 64 }) !== undefined
      ? { customerId: optionalString(body, "customer_id", { maxLength: 64 }) }
      : {}),
    ...(optionalString(body, "email", { maxLength: 320 }) !== undefined
      ? { email: optionalString(body, "email", { maxLength: 320 }) }
      : {}),
    ...(optionalString(body, "currency_code", { maxLength: 3 }) !== undefined
      ? {
          currencyCode: optionalString(body, "currency_code", {
            maxLength: 3,
          }),
        }
      : {}),
    ...(optionalString(body, "locale", { maxLength: 35 }) !== undefined
      ? { locale: optionalString(body, "locale", { maxLength: 35 }) }
      : {}),
    ...(optionalString(body, "sales_channel_id", { maxLength: 64 }) !==
    undefined
      ? {
          salesChannelId: optionalString(body, "sales_channel_id", {
            maxLength: 64,
          }),
        }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseUpdateCartInput(input: unknown): UpdateCartInput {
  const body = expectObject(input);
  const result: UpdateCartInput = {};

  assignNullable(result, "email", body, "email", 320);
  assignNullable(result, "locale", body, "locale", 35);
  assignNullable(result, "customerId", body, "customer_id", 64);
  assignNullable(result, "regionId", body, "region_id", 64);

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  if (body.shipping_address !== undefined) {
    result.shippingAddress =
      body.shipping_address === null
        ? null
        : parseCartAddress(body.shipping_address);
  }
  if (body.billing_address !== undefined) {
    result.billingAddress =
      body.billing_address === null
        ? null
        : parseCartAddress(body.billing_address);
  }

  return result;
}

function parseAddLineItemInput(input: unknown): AddLineItemInput {
  const body = expectObject(input);
  const quantity =
    body.quantity === undefined
      ? 1
      : parseQuantity(body, "quantity", 1);
  const metadata = optionalMetadata(body);

  return {
    variantId: requiredString(body, "variant_id", { maxLength: 64 }),
    quantity: quantity as number,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseUpdateLineItemInput(input: unknown): UpdateLineItemInput {
  const body = expectObject(input);
  return {
    quantity: parseQuantity(body, "quantity", 1) as number,
  };
}

function parseShippingMethodInput(input: unknown): ShippingMethodInput {
  const body = expectObject(input);
  const metadata = optionalMetadata(body);
  const name = optionalString(body, "name", { maxLength: 200 });
  const description = optionalString(body, "description", { maxLength: 500 });
  const shippingOptionId = optionalString(body, "shipping_option_id", {
    maxLength: 64,
  });

  let amount: number | undefined;
  if (body.amount !== undefined) {
    if (
      typeof body.amount !== "number" ||
      !Number.isInteger(body.amount) ||
      body.amount < 0
    ) {
      throw new CommerceError(
        "invalid_data",
        "amount must be an integer >= 0"
      );
    }
    amount = body.amount;
  }

  return {
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(amount !== undefined ? { amount } : {}),
    isTaxInclusive: optionalBoolean(body, "is_tax_inclusive") ?? false,
    ...(shippingOptionId !== undefined ? { shippingOptionId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseCartCustomerInput(input: unknown): CartCustomerInput {
  const body = expectObject(input);
  const result: CartCustomerInput = {};

  assignNullable(result, "customerId", body, "customer_id", 64);
  assignNullable(result, "email", body, "email", 320);

  return result;
}

function parseCartAddress(input: unknown): CartAddressInput {
  const body = expectObject(input, "address");
  const result: CartAddressInput = {};

  const nullable = (
    key: keyof CartAddressInput,
    field: string,
    maxLength?: number
  ) => {
    if (body[field] === undefined) {
      return;
    }
    if (body[field] === null || body[field] === "") {
      (result as Record<string, unknown>)[key] = null;
      return;
    }
    (result as Record<string, unknown>)[key] =
      optionalString(body, field, { maxLength }) ?? null;
  };

  nullable("company", "company", 200);
  nullable("firstName", "first_name", 100);
  nullable("lastName", "last_name", 100);
  nullable("address1", "address_1", 500);
  nullable("address2", "address_2", 500);
  nullable("city", "city", 100);
  nullable("countryCode", "country_code", 2);
  nullable("province", "province", 100);
  nullable("postalCode", "postal_code", 32);
  nullable("phone", "phone", 32);

  if (typeof result.countryCode === "string") {
    result.countryCode = result.countryCode.toUpperCase();
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  return result;
}

function parseQuantity(
  body: Record<string, unknown>,
  field: string,
  minimum: number
): number {
  const value = body[field];
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < minimum
  ) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be an integer >= ${minimum}`
    );
  }
  if (value > MAX_CART_LINE_QUANTITY) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be an integer <= ${MAX_CART_LINE_QUANTITY}`
    );
  }
  return value;
}

function assignNullable(
  target: object,
  key: string,
  body: Record<string, unknown>,
  field: string,
  maxLength?: number
): void {
  if (body[field] === undefined) {
    return;
  }
  const store = target as Record<string, unknown>;
  if (body[field] === null || body[field] === "") {
    store[key] = null;
    return;
  }
  store[key] = optionalString(body, field, { maxLength }) ?? null;
}
