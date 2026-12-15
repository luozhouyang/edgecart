import {
  and,
  asc,
  eq,
  getTableColumns,
  inArray,
  is,
  isNull,
  SQL,
  sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { Column } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  CommerceError,
  ID_PREFIX,
  newId,
  mergeMetadata,
  computeAggregateTotals,
  computeAmountTotals,
  toCartDTO,
  toCartLineItemDTO,
  toCartShippingMethodDTO,
  product,
  productCollection,
  productOptionValue,
  productType,
  productVariant,
  productVariantOption,
  cart,
  cartAddress,
  cartLineItem,
  cartPromotion,
  cartShippingMethod,
  promotion,
  storeCurrency,
  region,
  shippingOption,
  shippingOptionPrice,
  inventoryItem,
  productVariantInventoryItem,
  payment,
  paymentCollection,
  giftCard,
  assertCurrencyExists,
} from "@edgecart/commerce-core";
import type {
  CartAddressRow,
  CartLineItemRow,
  CartRow,
  CartShippingMethodRow,
  CommerceDatabase,
} from "@edgecart/commerce-core";
import type {
  CartAdjustmentDTO,
  CartDTO,
  CartGiftCardDTO,
  CartTaxLineDTO,
  Metadata,
  ShippingMethodData,
} from "@edgecart/contract";
import type {
  AddLineItemInput,
  ApplyPromotionInput,
  CartAddressInput,
  CartCustomerInput,
  CreateCartInput,
  ShippingMethodInput,
  UpdateCartInput,
  UpdateLineItemInput,
} from "@edgecart/api-schemas";

import {
  getCustomerById,
  getCustomerGroupIdsForCustomer,
  addPromotionToCartForStore,
  calculateCartPromotionsForStore,
  removePromotionFromCartForStore,
  calculateCartTaxLinesForStore,
  assertSalesChannelsForStore,
} from "@edgecart/commerce-sales";

import {
  isProductVisibleInSalesChannels,
  resolvePriceForVariant,
} from "@edgecart/commerce-catalog";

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
  input: CreateCartInput
): Promise<CartDTO> {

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
  const isEditCart = row.metadata?.orderEdit === true;

  const [
    itemRows,
    methodRows,
    shippingAddress,
    billingAddress,
    automaticTaxes,
    linkedPromotionRows,
    giftCards,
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
    isEditCart
      ? db
          .select({
            promotionId: cartPromotion.promotionId,
            code: promotion.code,
          })
          .from(cartPromotion)
          .innerJoin(
            promotion,
            eq(promotion.id, cartPromotion.promotionId)
          )
          .where(
            and(
              eq(cartPromotion.storeId, storeId),
              eq(cartPromotion.cartId, cartId)
            )
          )
      : Promise.resolve([]),
    loadCartGiftCards(db, storeId, cartId),
  ]);

  const linkedPromotionIds = new Set(
    linkedPromotionRows.map((link) => link.promotionId)
  );
  const linkedPromotionCodes = new Map(
    linkedPromotionRows.map((link) => [link.promotionId, link.code])
  );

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
    const computedTax = computedTaxLines.items.get(item.id) ?? [];
    const computedAdjustments =
      computedPromotions.itemAdjustments.get(item.id) ?? [];
    const snapshot = isEditCart
      ? editLineSnapshot(
          item,
          computedAdjustments,
          computedTax,
          linkedPromotionIds
        )
      : null;
    const adjustments = snapshot?.adjustments ?? computedAdjustments;
    const taxLines = snapshot?.taxLines ?? computedTax;
    return toCartLineItemDTO(
      item,
      computeAmountTotals({
        unitAmount: item.unitPrice,
        quantity: item.quantity,
        isTaxInclusive: item.isTaxInclusive,
        adjustments,
        taxLines,
      }),
      [],
      [],
      taxLines,
      adjustments
    );
  });

  const shippingMethods = methodRows.map((method) => {
    const computedTax = computedTaxLines.shippingMethods.get(method.id) ?? [];
    const computedAdjustments =
      computedPromotions.shippingAdjustments.get(method.id) ?? [];
    const snapshot = isEditCart
      ? editMethodSnapshot(
          method,
          computedAdjustments,
          computedTax,
          linkedPromotionIds
        )
      : null;
    const adjustments = snapshot?.adjustments ?? computedAdjustments;
    const taxLines = snapshot?.taxLines ?? computedTax;
    return toCartShippingMethodDTO(
      method,
      computeAmountTotals({
        unitAmount: method.amount,
        quantity: 1,
        isTaxInclusive: method.isTaxInclusive,
        adjustments,
        taxLines,
      }),
      [],
      [],
      taxLines,
      adjustments
    );
  });

  const totals = computeAggregateTotals(items, shippingMethods);
  const promotions = isEditCart
    ? withSeededPromotions(
        computedPromotions.promotions,
        items,
        shippingMethods,
        linkedPromotionCodes
      )
    : computedPromotions.promotions;

  return toCartDTO(
    row,
    items,
    shippingMethods,
    totals,
    shippingAddress,
    billingAddress,
    promotions,
    giftCards
  );
}

export async function updateCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  input: UpdateCartInput
): Promise<CartDTO> {
  const row = await getCartRow(db, storeId, cartId);
  assertCartOpen(row);

  const set: Partial<typeof cart.$inferInsert> = {};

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

  const statements: BatchItem<"sqlite">[] = [];

  if (input.shippingAddress !== undefined) {
    if (input.shippingAddress === null) {
      set.shippingAddressId = null;
    } else {
      const addressId = await upsertCartAddress(
        db,
        storeId,
        cartId,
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
        cartId,
        row.billingAddressId,
        row.customerId,
        input.billingAddress,
        statements
      );
      set.billingAddressId = addressId;
    }
  }

  let cartUpdateIndex: number | null = null;
  if (Object.keys(set).length > 0) {
    cartUpdateIndex = statements.length;
    statements.push(
      db
        .update(cart)
        .set(set)
        .where(
          and(
            eq(cart.id, cartId),
            eq(cart.storeId, storeId),
            cartIsOpenSql(storeId, cartId)
          )
        )
        .returning({ id: cart.id })
    );
  }

  if (set.customerId !== undefined || set.regionId !== undefined) {
    statements.push(
      ...(await buildRepriceCartLineStatements(db, storeId, {
        id: cartId,
        customerId:
          set.customerId !== undefined ? set.customerId : row.customerId,
        regionId: set.regionId !== undefined ? set.regionId : row.regionId,
        currencyCode:
          set.currencyCode !== undefined
            ? set.currencyCode
            : row.currencyCode,
      }))
    );
  }

  if (statements.length > 0) {
    const [firstStatement, ...restStatements] = statements;
    const results = (await db.batch([
      firstStatement,
      ...restStatements,
    ])) as unknown[];
    if (cartUpdateIndex !== null) {
      assertGuardedCartUpdate(results, cartUpdateIndex);
    }
  }

  return await getCartForStore(db, storeId, cartId);
}

export async function addLineItemToCart(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  input: AddLineItemInput,
  options: { salesChannelIds?: readonly string[] } = {}
): Promise<CartDTO> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);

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
    const updated = await db
      .update(cartLineItem)
      .set({ quantity, unitPrice: price.amount })
      .where(
        and(
          eq(cartLineItem.id, existing.id),
          eq(cartLineItem.storeId, storeId),
          eq(cartLineItem.cartId, cartId),
          isNull(cartLineItem.deletedAt),
          cartIsOpenSql(storeId, cartId)
        )
      )
      .returning({ id: cartLineItem.id });
    if (updated.length === 0) {
      throw new CommerceError("conflict", "Cart is already completed");
    }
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

  const inserted = await db
    .insert(cartLineItem)
    .select(
      insertIntoOpenCartSql(
        cartLineItem,
        {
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
            optionId: row.value.optionId,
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
        },
        storeId,
        cartId
      )
    )
    .returning({ id: cartLineItem.id });
  if (inserted.length === 0) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

  return await getCartForStore(db, storeId, cartId);
}

export async function updateCartLineItem(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  lineId: string,
  input: UpdateLineItemInput
): Promise<CartDTO> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);
  const lineItem = await getLineItemRow(db, storeId, cartId, lineId);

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

  const updated = await db
    .update(cartLineItem)
    .set({ quantity: input.quantity, unitPrice })
    .where(
      and(
        eq(cartLineItem.id, lineId),
        eq(cartLineItem.storeId, storeId),
        eq(cartLineItem.cartId, cartId),
        isNull(cartLineItem.deletedAt),
        cartIsOpenSql(storeId, cartId)
      )
    )
    .returning({ id: cartLineItem.id });
  if (updated.length === 0) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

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

  const deleted = await db
    .update(cartLineItem)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(cartLineItem.id, lineId),
        eq(cartLineItem.storeId, storeId),
        eq(cartLineItem.cartId, cartId),
        isNull(cartLineItem.deletedAt),
        cartIsOpenSql(storeId, cartId)
      )
    )
    .returning({ id: cartLineItem.id });
  if (deleted.length === 0) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

  return lineId;
}

export async function addCartShippingMethod(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  input: ShippingMethodInput
): Promise<CartDTO> {
  const cartRow = await getCartRow(db, storeId, cartId);
  assertCartOpen(cartRow);

  let name = input.name;
  let amount = input.amount;
  let shippingOptionData: ShippingMethodData | null = null;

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

  const inserted = await db
    .insert(cartShippingMethod)
    .select(
      insertIntoOpenCartSql(
        cartShippingMethod,
        {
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
        },
        storeId,
        cartId
      )
    )
    .returning({ id: cartShippingMethod.id });
  if (inserted.length === 0) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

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

  const deleted = await db
    .update(cartShippingMethod)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(cartShippingMethod.id, methodId),
        eq(cartShippingMethod.storeId, storeId),
        eq(cartShippingMethod.cartId, cartId),
        isNull(cartShippingMethod.deletedAt),
        cartIsOpenSql(storeId, cartId)
      )
    )
    .returning({ id: cartShippingMethod.id });
  if (deleted.length === 0) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

  return methodId;
}

export async function applyCartPromotion(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  input: ApplyPromotionInput
): Promise<CartDTO> {
  await addPromotionToCartForStore(db, storeId, cartId, input);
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
  input: CartCustomerInput,
  options?: { allowClosedUnderClaim?: boolean }
): Promise<CartDTO> {
  const cartRow = await getCartRow(db, storeId, cartId);
  if (!options?.allowClosedUnderClaim) {
    assertCartOpen(cartRow);
  }

  const set: Partial<typeof cart.$inferInsert> = {};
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
    const statements: BatchItem<"sqlite">[] = [
      db
        .update(cart)
        .set(set)
        .where(
          and(
            eq(cart.id, cartId),
            eq(cart.storeId, storeId),
            cartIsOpenSql(
              storeId,
              cartId,
              options?.allowClosedUnderClaim === true
            )
          )
        )
        .returning({ id: cart.id }),
    ];

    if (set.customerId !== undefined) {
      statements.push(
        ...(await buildRepriceCartLineStatements(
          db,
          storeId,
          {
            id: cartId,
            customerId: set.customerId,
            regionId: cartRow.regionId,
            currencyCode: cartRow.currencyCode,
          },
          options?.allowClosedUnderClaim === true
        ))
      );
    }

    const [firstStatement, ...restStatements] = statements;
    const results = (await db.batch([
      firstStatement,
      ...restStatements,
    ])) as unknown[];
    assertGuardedCartUpdate(results, 0);
  }

  return await getCartForStore(db, storeId, cartId);
}

/**
 * Builds the guarded line-price updates for a buyer or region change, so
 * region/customer/customer-group price rules apply to lines added earlier.
 * Custom prices and lines whose variant no longer has an applicable price are
 * left untouched. The caller runs these statements in the same batch as the
 * cart-header update so a closed cart cannot be repriced.
 */
async function buildRepriceCartLineStatements(
  db: CommerceDatabase,
  storeId: string,
  cartRow: Pick<CartRow, "id" | "regionId" | "customerId" | "currencyCode">,
  allowClosedUnderClaim = false
): Promise<BatchItem<"sqlite">[]> {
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
    (line): line is CartLineItemRow & { variantId: string } =>
      line.variantId !== null
  );
  if (linesWithVariants.length === 0) {
    return [];
  }

  const customerGroupIds = cartRow.customerId
    ? await getCustomerGroupIdsForCustomer(
        db,
        storeId,
        cartRow.customerId
      )
    : [];

  const statements: BatchItem<"sqlite">[] = [];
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
              eq(cartLineItem.storeId, storeId),
              eq(cartLineItem.cartId, cartRow.id),
              isNull(cartLineItem.deletedAt),
              cartIsOpenSql(storeId, cartRow.id, allowClosedUnderClaim)
            )
          )
      );
    }
  }

  return statements;
}

// ---------------------------------------------------------------------------
// totals
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

/**
 * Reads the gift-card tenders applied to the cart's payment collection.
 *
 * A gift card is an immediately captured payment (provider `gift_card`) on
 * the cart collection. Canceled tenders are excluded, so the reported total
 * follows removals without deleting history.
 */
async function loadCartGiftCards(
  db: CommerceDatabase,
  storeId: string,
  cartId: string
): Promise<CartGiftCardDTO[]> {
  const [collection] = await db
    .select({ id: paymentCollection.id })
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.cartId, cartId)
      )
    )
    .limit(1);

  if (!collection) {
    return [];
  }

  const rows = await db
    .select({
      paymentId: payment.id,
      amount: payment.amount,
      metadata: payment.metadata,
    })
    .from(payment)
    .where(
      and(
        eq(payment.storeId, storeId),
        eq(payment.paymentCollectionId, collection.id),
        eq(payment.providerId, "gift_card"),
        isNull(payment.canceledAt)
      )
    )
    .orderBy(asc(payment.createdAt));

  const entries = rows.flatMap((row) => {
    const giftCardId = row.metadata?.giftCardId;
    return typeof giftCardId === "string"
      ? [{ ...row, giftCardId }]
      : [];
  });
  if (entries.length === 0) {
    return [];
  }

  const cardRows = await db
    .select({ id: giftCard.id, codeLast4: giftCard.codeLast4 })
    .from(giftCard)
    .where(
      and(
        eq(giftCard.storeId, storeId),
        inArray(
          giftCard.id,
          entries.map((entry) => entry.giftCardId)
        )
      )
    );
  const last4ById = new Map(
    cardRows.map((row) => [row.id, row.codeLast4])
  );

  return entries.map((entry) => ({
    giftCardId: entry.giftCardId,
    paymentId: entry.paymentId,
    // A deleted card drops out of the join; keep the tender visible so the
    // amount due stays correct.
    last4: last4ById.get(entry.giftCardId) ?? "",
    amount: entry.amount,
  }));
}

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

function editLineSnapshot(
  item: CartLineItemRow,
  computedAdjustments: CartAdjustmentDTO[],
  computedTaxLines: CartTaxLineDTO[],
  linkedPromotionIds: Set<string>
): { adjustments: CartAdjustmentDTO[]; taxLines: CartTaxLineDTO[] } | null {
  const seedAdjustments = readSeedAdjustments(item.metadata);
  if (!seedAdjustments) {
    return null;
  }

  const seedQuantity = readSeedQuantity(item.metadata);
  return {
    adjustments: mergeSnapshotAdjustments(
      seedAdjustments,
      seedQuantity,
      item.quantity,
      computedAdjustments,
      linkedPromotionIds
    ),
    taxLines: readSeedTaxLines(item.metadata) ?? computedTaxLines,
  };
}

function editMethodSnapshot(
  method: CartShippingMethodRow,
  computedAdjustments: CartAdjustmentDTO[],
  computedTaxLines: CartTaxLineDTO[],
  linkedPromotionIds: Set<string>
): { adjustments: CartAdjustmentDTO[]; taxLines: CartTaxLineDTO[] } | null {
  const seedAdjustments = readSeedAdjustments(method.metadata);
  if (!seedAdjustments) {
    return null;
  }

  return {
    adjustments: mergeSnapshotAdjustments(
      seedAdjustments,
      1,
      1,
      computedAdjustments,
      linkedPromotionIds
    ),
    taxLines: readSeedTaxLines(method.metadata) ?? computedTaxLines,
  };
}

/**
 * Edit carts lock the order's line/shipping snapshots. Seeded adjustments are
 * scaled with the line quantity instead of being recomputed from live
 * promotions/tax (spec 6.9: an edit must not re-evaluate discounts already
 * applied to the order). A promotion explicitly removed from the working cart
 * has no `cart_promotion` link and its seed adjustment is dropped; promotions
 * applied during the edit are not in the seed set and keep their computed
 * adjustment.
 */
function mergeSnapshotAdjustments(
  seedAdjustments: CartAdjustmentDTO[],
  seedQuantity: number,
  quantity: number,
  computedAdjustments: CartAdjustmentDTO[],
  linkedPromotionIds: Set<string>
): CartAdjustmentDTO[] {
  const ratio =
    seedQuantity > 0 && quantity !== seedQuantity
      ? quantity / seedQuantity
      : 1;
  const scaled =
    ratio === 1
      ? seedAdjustments
      : seedAdjustments.map((adjustment) => ({
          ...adjustment,
          amount: Math.round(adjustment.amount * ratio),
        }));

  const seedPromotionIds = new Set(
    seedAdjustments
      .map((adjustment) => adjustment.promotionId)
      .filter((id): id is string => Boolean(id))
  );

  const merged = scaled.filter(
    (adjustment) =>
      !adjustment.promotionId ||
      linkedPromotionIds.has(adjustment.promotionId)
  );

  for (const adjustment of computedAdjustments) {
    if (
      adjustment.promotionId &&
      seedPromotionIds.has(adjustment.promotionId)
    ) {
      continue;
    }
    merged.push(adjustment);
  }

  return merged;
}

function readSeedQuantity(metadata: Metadata | null): number {
  const value = metadata?.seedQuantity;
  return typeof value === "number" && value > 0 ? value : 1;
}

function readSeedAdjustments(
  metadata: Metadata | null
): CartAdjustmentDTO[] | null {
  const value = metadata?.seedAdjustments;
  return Array.isArray(value)
    ? (value as unknown as CartAdjustmentDTO[])
    : null;
}

function readSeedTaxLines(
  metadata: Metadata | null
): CartTaxLineDTO[] | null {
  const value = metadata?.seedTaxLines;
  return Array.isArray(value) ? (value as unknown as CartTaxLineDTO[]) : null;
}

/**
 * Live promotion calculation skips a promotion whose usage limit is now
 * reached, but an edit cart keeps its seed adjustment. Surface the seeded
 * promotion in the cart's promotions list so the UI can still identify and
 * remove it.
 */
function withSeededPromotions(
  computed: { id: string; code: string | null; amount: number }[],
  items: { adjustments: { promotionId: string | null; amount: number }[] }[],
  shippingMethods: {
    adjustments: { promotionId: string | null; amount: number }[];
  }[],
  linkedPromotionCodes: Map<string, string | null>
) {
  const result = [...computed];
  const seen = new Set(result.map((entry) => entry.id));
  const amounts = new Map<string, number>();

  const add = (adjustment: {
    promotionId: string | null;
    amount: number;
  }): void => {
    if (!adjustment.promotionId) return;
    amounts.set(
      adjustment.promotionId,
      (amounts.get(adjustment.promotionId) ?? 0) +
        Math.abs(adjustment.amount)
    );
  };

  for (const item of items) {
    for (const adjustment of item.adjustments) add(adjustment);
  }
  for (const method of shippingMethods) {
    for (const adjustment of method.adjustments) add(adjustment);
  }

  for (const [id, amount] of amounts) {
    if (seen.has(id) || !linkedPromotionCodes.has(id)) {
      continue;
    }
    result.push({
      id,
      code: linkedPromotionCodes.get(id) ?? null,
      amount,
    });
  }

  return result;
}

function assertCartOpen(row: CartRow): void {
  if (row.completedAt) {
    throw new CommerceError("conflict", "Cart is already completed");
  }
}

/**
 * In-batch predicate: the cart exists, belongs to the store, is not deleted
 * and has not been completed (checkout or draft conversion claim). Child
 * writes use this so a mutation that passed its open-cart read before the
 * cart closed cannot still insert/update/delete rows afterwards.
 *
 * `allowClosedUnderClaim` is internal for a checkout claim owner updating its
 * own closed cart (for example linking a guest cart to the signed-in buyer).
 * It still requires the cart to exist and not be deleted.
 */
function cartIsOpenSql(
  storeId: string,
  cartId: string,
  allowClosedUnderClaim = false
): SQL {
  if (allowClosedUnderClaim) {
    return sql`exists (
      select 1 from ${cart}
      where ${cart.id} = ${cartId}
        and ${cart.storeId} = ${storeId}
        and ${cart.deletedAt} is null
    )`;
  }
  return sql`exists (
    select 1 from ${cart}
    where ${cart.id} = ${cartId}
      and ${cart.storeId} = ${storeId}
      and ${cart.completedAt} is null
      and ${cart.deletedAt} is null
  )`;
}

/**
 * Builds an INSERT ... SELECT for a cart child row whose source SELECT only
 * yields a row while the cart is still open. Column order follows the table
 * definition so the typed insert-select matches every column.
 */
function insertIntoOpenCartSql(
  table: SQLiteTable,
  values: Record<string, unknown>,
  storeId: string,
  cartId: string
): SQL {
  const columns = getTableColumns(table) as Record<string, Column>;
  const selectList = Object.entries(columns).map(([key, column]) => {
    if (Object.prototype.hasOwnProperty.call(values, key)) {
      const value = values[key];
      if (value !== undefined) {
        return sql`${sql.param(value, column)}`;
      }
    }
    if (column.default !== undefined) {
      return is(column.default, SQL)
        ? (column.default as SQL)
        : sql`${sql.param(column.default, column)}`;
    }
    return sql`null`;
  });
  return sql`select ${sql.join(selectList, sql`, `)} where ${cartIsOpenSql(
    storeId,
    cartId
  )}`;
}

/** Verifies a guarded update's RETURNING result matched the open cart. */
function assertGuardedCartUpdate(results: unknown[], index: number): void {
  const result = results[index];
  if (!Array.isArray(result) || result.length === 0) {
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
  cartId: string,
  existingAddressId: string | null,
  customerId: string | null,
  address: CartAddressInput,
  statements: BatchItem<"sqlite">[]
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
          .set(address)
          .where(
            and(
              eq(cartAddress.id, existingAddressId),
              eq(cartAddress.storeId, storeId),
              cartIsOpenSql(storeId, cartId)
            )
          )
      );
      return existingAddressId;
    }
  }

  const addressId = newId(ID_PREFIX.cartAddress);
  statements.push(
    db
      .insert(cartAddress)
      .select(
        insertIntoOpenCartSql(
          cartAddress,
          {
            id: addressId,
            storeId,
            customerId,
            ...address,
          },
          storeId,
          cartId
        )
      )
  );
  return addressId;
}

// ---------------------------------------------------------------------------
// parsers
// ---------------------------------------------------------------------------

/** API body of `POST /carts`. All fields are untrusted and optional. */
/** API body of `POST /carts/:id`. All fields are untrusted and optional. */
/** Nested shipping/billing address on cart update. */
/** API body of `POST /carts/:id/line-items`. */
/** API body of `POST /carts/:id/line-items/:lineId`. */
/** API body of `POST /carts/:id/shipping-methods`. */
/** API body of `POST /carts/:id/customer`. */
/**
 * API body of `POST /carts/:id/promotions`. Mirrors the request type owned by
 * `@edgecart/commerce-sales`; that package does not re-export it.
 */
