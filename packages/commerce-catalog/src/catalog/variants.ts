import {
  CommerceError,
  newId,
  ID_PREFIX,
  productVariant,
  productOptionValue,
  productVariantOption,
  isUniqueViolation,
  mergeMetadata,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { ProductVariantDTO, VariantRequest } from "@edgecart/contract";
import { eq, and } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadProductOptionRecords, loadVariantDTO, getVariantRow } from "./_hydrate";
import { parseVariantInput } from "./_inputs";
import { getProductById } from "./products";

export async function createVariantForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  body: VariantRequest
): Promise<ProductVariantDTO> {
  const input = parseVariantInput(body, true);
  await getProductById(db, storeId, productId);

  const optionRecords = await loadProductOptionRecords(
    db,
    storeId,
    productId
  );

  const links: string[] = [];
  const extraValues: {
    id: string;
    optionId: string;
    value: string;
    rank: number;
  }[] = [];
  const variantOptions = input.options ?? {};

  for (const [optionTitle, value] of Object.entries(variantOptions)) {
    const option = optionRecords.find(
      (candidate) =>
        candidate.title.toLowerCase() === optionTitle.trim().toLowerCase()
    );
    if (!option) {
      throw new CommerceError(
        "invalid_data",
        `Unknown product option "${optionTitle}"`
      );
    }

    let optionValue = option.values.find(
      (candidate) => candidate.value === value
    );
    if (!optionValue) {
      optionValue = {
        id: newId(ID_PREFIX.productOptionValue),
        value,
        rank: option.values.length,
      };
      option.values.push(optionValue);
      extraValues.push({
        id: optionValue.id,
        optionId: option.id,
        value,
        rank: optionValue.rank,
      });
    }
    links.push(optionValue.id);
  }

  const variantId = newId(ID_PREFIX.productVariant);

  try {
    const statements: BatchItem<"sqlite">[] = [
      db.insert(productVariant).values({
        id: variantId,
        storeId,
        productId,
        title: input.title,
        sku: input.sku ?? null,
        barcode: input.barcode ?? null,
        ean: input.ean ?? null,
        upc: input.upc ?? null,
        allowBackorder: input.allowBackorder ?? false,
        manageInventory: input.manageInventory ?? true,
        hsCode: input.hsCode ?? null,
        originCountry: input.originCountry ?? null,
        midCode: input.midCode ?? null,
        material: input.material ?? null,
        weight: input.weight ?? null,
        length: input.length ?? null,
        height: input.height ?? null,
        width: input.width ?? null,
        variantRank: input.variantRank ?? 0,
        thumbnail: input.thumbnail ?? null,
        metadata: input.metadata ?? null,
      }),
    ];

    for (const value of extraValues) {
      statements.push(
        db.insert(productOptionValue).values({
          id: value.id,
          storeId,
          optionId: value.optionId,
          value: value.value,
          rank: value.rank,
        })
      );
    }

    for (const optionValueId of links) {
      statements.push(
        db.insert(productVariantOption).values({
          variantId,
          optionValueId,
        })
      );
    }

    const [firstStatement, ...restStatements] = statements;
    await db.batch([firstStatement, ...restStatements]);

    const [row] = await db
      .select()
      .from(productVariant)
      .where(eq(productVariant.id, variantId))
      .limit(1);

    return await loadVariantDTO(db, row!);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A variant with the same SKU, barcode, EAN or UPC already exists"
      );
    }
    throw error;
  }
}

export async function updateVariantForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string,
  body: VariantRequest
): Promise<ProductVariantDTO> {
  await getProductById(db, storeId, productId);
  const current = await getVariantRow(db, storeId, productId, variantId);
  const input = parseVariantInput(body, false);

  const set: Partial<typeof productVariant.$inferInsert> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.sku !== undefined) set.sku = input.sku;
  if (input.barcode !== undefined) set.barcode = input.barcode;
  if (input.ean !== undefined) set.ean = input.ean;
  if (input.upc !== undefined) set.upc = input.upc;
  if (input.allowBackorder !== undefined)
    set.allowBackorder = input.allowBackorder;
  if (input.manageInventory !== undefined)
    set.manageInventory = input.manageInventory;
  if (input.hsCode !== undefined) set.hsCode = input.hsCode;
  if (input.originCountry !== undefined)
    set.originCountry = input.originCountry;
  if (input.midCode !== undefined) set.midCode = input.midCode;
  if (input.material !== undefined) set.material = input.material;
  if (input.weight !== undefined) set.weight = input.weight;
  if (input.length !== undefined) set.length = input.length;
  if (input.height !== undefined) set.height = input.height;
  if (input.width !== undefined) set.width = input.width;
  if (input.variantRank !== undefined) set.variantRank = input.variantRank;
  if (input.thumbnail !== undefined) set.thumbnail = input.thumbnail;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const statements: BatchItem<"sqlite">[] = [];

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(productVariant)
        .set(set)
        .where(
          and(
            eq(productVariant.id, variantId),
            eq(productVariant.storeId, storeId)
          )
        )
    );
  }

  if (input.options !== undefined) {
    const variantOptions = input.options;

    statements.push(
      db
        .delete(productVariantOption)
        .where(eq(productVariantOption.variantId, variantId))
    );

    const optionRecords = await loadProductOptionRecords(
      db,
      storeId,
      productId
    );
    const extraValues: {
      id: string;
      optionId: string;
      value: string;
      rank: number;
    }[] = [];
    const links: string[] = [];

    for (const [optionTitle, value] of Object.entries(variantOptions)) {
      const option = optionRecords.find(
        (candidate) =>
          candidate.title.toLowerCase() === optionTitle.trim().toLowerCase()
      );
      if (!option) {
        throw new CommerceError(
          "invalid_data",
          `Unknown product option "${optionTitle}"`
        );
      }

      let optionValue = option.values.find(
        (candidate) => candidate.value === value
      );
      if (!optionValue) {
        optionValue = {
          id: newId(ID_PREFIX.productOptionValue),
          value,
          rank: option.values.length,
        };
        option.values.push(optionValue);
        extraValues.push({
          id: optionValue.id,
          optionId: option.id,
          value,
          rank: optionValue.rank,
        });
      }
      links.push(optionValue.id);
    }

    for (const extra of extraValues) {
      statements.push(
        db.insert(productOptionValue).values({
          id: extra.id,
          storeId,
          optionId: extra.optionId,
          value: extra.value,
          rank: extra.rank,
        })
      );
    }

    for (const optionValueId of links) {
      statements.push(
        db.insert(productVariantOption).values({
          variantId,
          optionValueId,
        })
      );
    }
  }

  try {
    if (statements.length > 0) {
      const [firstStatement, ...restStatements] = statements;
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A variant with the same SKU, barcode, EAN or UPC already exists"
      );
    }
    throw error;
  }

  const [row] = await db
    .select()
    .from(productVariant)
    .where(eq(productVariant.id, variantId))
    .limit(1);

  return await loadVariantDTO(db, row!);
}

export async function deleteVariantForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string
): Promise<string> {
  await getVariantRow(db, storeId, productId, variantId);

  await db
    .update(productVariant)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId)
      )
    );

  return variantId;
}
