import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  addDraftLineItemForStore,
  addDraftShippingMethodForStore,
  addLineItemToCart,
  applyDraftPromotionForStore,
  campaign,
  cancelOrderForStore,
  capture,
  cart as cartTable,
  cartLineItem,
  cartPromotion,
  cartShippingMethod,
  convertDraftOrderForStore,
  createApiKeyForStore,
  createCampaignForStore,
  createCommerceDatabase,
  createDraftOrderForStore,
  createPromotionForStore,
  customer,
  deleteDraftOrderForStore,
  deleteDraftShippingMethodForStore,
  getCartForStore,
  getDraftOrderForStore,
  getOrderById,
  getOrderForBuyer,
  giftCard,
  listDraftOrdersForStore,
  MAX_GIFT_CARD_AMOUNT,
  order,
  outboxEvent,
  payment,
  paymentCollection,
  price,
  priceSet,
  product,
  productVariant,
  productVariantPriceSet,
  promotion,
  region,
  removeDraftPromotionForStore,
  store,
  updateDraftCustomerForStore,
  updateDraftOrderForStore,
  updateDraftRegionForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import {
  createApiKeySchema,
  createCampaignSchema,
  createPromotionSchema,
} from "../../packages/api-schemas/src/index.ts";
import type { CartDTO, OrderDTO } from "@edgecart/contract";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const OWNER_EMAIL = "owner@example.com";
const OTHER_STORE_ID = "str_other";

interface DraftResponse {
  order: OrderDTO;
  cart: CartDTO;
}

interface DeletedBody {
  id: string;
  object: string;
  deleted: boolean;
}

let db: CommerceDatabase;
let storeId = "";
let regionId = "";
let variantId = "";
let cookie = "";
let publishableKey = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  regionId = seeded.regionId;
  variantId = seeded.variantId;

  await db.insert(store).values({
    id: OTHER_STORE_ID,
    name: "Other store",
    handle: "other-store",
  });

  cookie = await signUpAndSignIn(OWNER_EMAIL);
  await addStoreMember(storeId, OWNER_EMAIL, "owner");
  await addStoreMember(OTHER_STORE_ID, OWNER_EMAIL, "owner");

  const user = await env.DB.prepare(
    "select id from user where email = ?"
  )
    .bind(OWNER_EMAIL)
    .first<{ id: string }>();
  const key = await createApiKeyForStore(
    db,
    storeId,
    user!.id,
    createApiKeySchema.parse({
      title: "Storefront",
      type: "publishable",
    })
  );
  publishableKey = key.token;
});

async function adminRequest(
  path: string,
  init: RequestInit = {},
  storeHeader: string = storeId
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-store-id", storeHeader);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(`http://localhost/api${path}`, { ...init, headers }, env);
}

async function storefrontRequest(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-publishable-api-key", publishableKey);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(`http://localhost/api${path}`, { ...init, headers }, env);
}

async function createDraftOverHttp(
  body: Record<string, unknown> = {
    regionId,
    currencyCode: "usd",
    email: "buyer@example.com",
  }
): Promise<DraftResponse> {
  const res = await adminRequest("/orders/drafts", {
    method: "POST",
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as DraftResponse;
}

describe("draft order service", () => {
  test("creates a draft with a hidden cart and adds a line", async () => {
    const draft = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
      email: "Buyer@Example.com",
    });

    expect(draft.order.status).toBe("draft");
    expect(draft.order.isDraftOrder).toBe(true);
    expect(draft.order.metadata.draftOrder).toBe(true);
    expect(draft.order.email).toBe("buyer@example.com");
    expect(draft.order.cartId).toBe(draft.cart.id);
    expect(draft.order.displayId).toBeGreaterThan(0);
    expect(draft.order.version).toBe(1);
    expect(draft.cart.metadata.draftOrder).toBe(true);

    await addLineItemToCart(db, storeId, draft.order.cartId, {
      variantId,
      quantity: 2,
    });

    const read = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(read.cart.items[0]?.quantity).toBe(2);
    expect(read.order.items).toHaveLength(0);

    const list = await listDraftOrdersForStore(db, storeId, {
      limit: 10,
      offset: 0,
    });
    expect(list.orders.map((row) => row.id)).toEqual([draft.order.id]);

    await deleteDraftOrderForStore(db, storeId, draft.order.id);

    await expect(
      getCartForStore(db, storeId, draft.order.cartId)
    ).rejects.toMatchObject({ type: "not_found" });
    await expect(
      getOrderById(db, storeId, draft.order.id)
    ).rejects.toMatchObject({ type: "not_found" });
    await expect(
      listDraftOrdersForStore(db, storeId, { limit: 10, offset: 0 })
    ).resolves.toMatchObject({ count: 0 });
  });

  test("refuses to delete a draft that has a payment collection", async () => {
    const draft = await seedDraftWithItem();
    await db.insert(paymentCollection).values({
      id: "paycol_draft_delete_guard",
      storeId,
      cartId: draft.cart.id,
      orderId: draft.order.id,
      currencyCode: "usd",
      amount: 4_000,
      authorizedAmount: 4_000,
    });

    await expect(
      deleteDraftOrderForStore(db, storeId, draft.order.id)
    ).rejects.toMatchObject({ type: "conflict" });

    // The rejected delete left the draft and its hidden cart intact.
    const still = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(still.order.id).toBe(draft.order.id);
    expect((await getCartForStore(db, storeId, draft.cart.id)).id).toBe(
      draft.cart.id
    );

    const plain = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    await deleteDraftOrderForStore(db, storeId, plain.order.id);
    await expect(
      getOrderById(db, storeId, plain.order.id)
    ).rejects.toMatchObject({ type: "not_found" });
  });
});

describe("admin draft order routes", () => {
  test("creates, lists and reads a draft", async () => {
    const created = await createDraftOverHttp();
    expect(created.order.status).toBe("draft");
    expect(created.cart.metadata.draftOrder).toBe(true);

    const list = await adminRequest("/orders/drafts");
    expect(list.status).toBe(200);
    const listed = (await list.json()) as {
      orders: OrderDTO[];
      count: number;
      offset: number;
      limit: number;
    };
    expect(listed.count).toBe(1);
    expect(listed.orders.map((row) => row.id)).toEqual([created.order.id]);

    const read = await adminRequest(`/orders/drafts/${created.order.id}`);
    expect(read.status).toBe(200);
    const body = (await read.json()) as DraftResponse;
    expect(body.order.id).toBe(created.order.id);
    expect(body.cart.id).toBe(created.cart.id);

    const missing = await adminRequest(`/orders/drafts/${created.order.id}`, {}, OTHER_STORE_ID);
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { type: string }).type).toBe("not_found");

    const otherList = await adminRequest("/orders/drafts", {}, OTHER_STORE_ID);
    expect(otherList.status).toBe(200);
    expect(((await otherList.json()) as { count: number }).count).toBe(0);
  });

  test("adds, updates and removes draft line items", async () => {
    const created = await createDraftOverHttp();

    const added = await adminRequest(
      `/orders/drafts/${created.order.id}/items`,
      {
        method: "POST",
        body: JSON.stringify({ variantId, quantity: 2 }),
      }
    );
    expect(added.status).toBe(201);
    const addedBody = (await added.json()) as DraftResponse;
    const lineId = addedBody.cart.items[0]?.id;
    expect(lineId).toBeTruthy();
    expect(addedBody.cart.items[0]?.quantity).toBe(2);

    const crossStore = await adminRequest(
      `/orders/drafts/${created.order.id}/items`,
      {
        method: "POST",
        body: JSON.stringify({ variantId, quantity: 1 }),
      },
      OTHER_STORE_ID
    );
    expect(crossStore.status).toBe(404);

    const updated = await adminRequest(
      `/orders/drafts/${created.order.id}/items/${lineId}`,
      {
        method: "POST",
        body: JSON.stringify({ quantity: 3 }),
      }
    );
    expect(updated.status).toBe(200);
    const updatedBody = (await updated.json()) as DraftResponse;
    expect(updatedBody.cart.items[0]?.quantity).toBe(3);

    const removed = await adminRequest(
      `/orders/drafts/${created.order.id}/items/${lineId}`,
      { method: "DELETE" }
    );
    expect(removed.status).toBe(200);
    const removedBody = (await removed.json()) as DeletedBody;
    expect(removedBody).toMatchObject({
      id: lineId,
      object: "line_item",
      deleted: true,
    });

    const after = await adminRequest(`/orders/drafts/${created.order.id}`);
    expect(((await after.json()) as DraftResponse).cart.items).toHaveLength(0);
  });

  test("deletes a draft and its hidden cart", async () => {
    const created = await createDraftOverHttp();

    const deleted = await adminRequest(
      `/orders/drafts/${created.order.id}`,
      { method: "DELETE" },
      OTHER_STORE_ID
    );
    expect(deleted.status).toBe(404);

    const ok = await adminRequest(`/orders/drafts/${created.order.id}`, {
      method: "DELETE",
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()) as DeletedBody).toMatchObject({
      id: created.order.id,
      object: "order",
      deleted: true,
    });

    const read = await adminRequest(`/orders/drafts/${created.order.id}`);
    expect(read.status).toBe(404);
    await expect(
      getCartForStore(db, storeId, created.cart.id)
    ).rejects.toMatchObject({ type: "not_found" });
  });
});

describe("storefront cart guard", () => {
  test("hides draft and order-edit carts from storefront routes", async () => {
    const draft = await createDraftOverHttp();

    const read = await storefrontRequest(`/store/carts/${draft.cart.id}`);
    expect(read.status).toBe(404);
    expect(((await read.json()) as { type: string }).type).toBe("not_found");

    const mutate = await storefrontRequest(
      `/store/carts/${draft.cart.id}/line-items`,
      {
        method: "POST",
        body: JSON.stringify({ variantId, quantity: 1 }),
      }
    );
    expect(mutate.status).toBe(404);

    await db.insert(cartTable).values({
      id: "cart_edit_guard",
      storeId,
      currencyCode: "usd",
      metadata: { orderEdit: true },
    });
    const editRead = await storefrontRequest("/store/carts/cart_edit_guard");
    expect(editRead.status).toBe(404);

    // The guard must not affect ordinary storefront carts.
    const normal = await storefrontRequest("/store/carts", {
      method: "POST",
      body: JSON.stringify({ currencyCode: "usd" }),
    });
    expect(normal.status).toBe(201);
    const normalBody = (await normal.json()) as { cart: CartDTO };
    const normalRead = await storefrontRequest(
      `/store/carts/${normalBody.cart.id}`
    );
    expect(normalRead.status).toBe(200);
  });
});

async function seedDraftWithItem(): Promise<DraftResponse> {
  const draft = await createDraftOrderForStore(db, storeId, {
    regionId,
    currencyCode: "usd",
    email: "buyer@example.com",
  });
  await addLineItemToCart(db, storeId, draft.order.cartId, {
    variantId,
    quantity: 1,
  });
  return draft;
}

/** A convertible draft: one shippable line, a shipping method and address. */
async function seedConvertibleDraft(): Promise<DraftResponse> {
  const draft = await seedDraftWithItem();
  await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
    name: "Standard",
    amount: 0,
    isTaxInclusive: false,
  });
  await addDraftShippingAddress(draft.order.id);
  return draft;
}

/** Shippable conversion requires an address; most tests are not about it. */
async function addDraftShippingAddress(draftId: string): Promise<void> {
  await updateDraftOrderForStore(db, storeId, draftId, {
    shippingAddress: {
      firstName: "Ada",
      lastName: "Lovelace",
      address1: "1 Main St",
      city: "Test",
      countryCode: "us",
    },
  });
}

/**
 * Wraps D1 so the first standalone statement matching the pattern pauses
 * before execution. The promise resolves once that statement has passed its
 * pre-reads and is about to write, letting a test commit a competing claim
 * first and then release the mutation to prove its in-batch guard sees the
 * closed cart.
 */
function gateCartChildWrite(pattern: RegExp): {
  db: CommerceDatabase;
  arrived: Promise<void>;
  release: () => void;
} {
  let signalArrived!: () => void;
  const arrived = new Promise<void>((resolve) => {
    signalArrived = resolve;
  });
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let matched = false;

  const client = new Proxy(env.DB as any, {
    get(target, property, receiver) {
      if (property === "prepare") {
        return (sqlText: string) => {
          const statement = target.prepare(sqlText);
          if (matched || !pattern.test(sqlText)) {
            return statement;
          }
          matched = true;
          return new Proxy(statement, {
            get(stmtTarget, stmtProperty, stmtReceiver) {
              if (stmtProperty === "bind") {
                return (...values: unknown[]) => {
                  const bound = stmtTarget.bind(...values);
                  return new Proxy(bound, {
                    get(boundTarget, boundProperty, boundReceiver) {
                      if (
                        boundProperty === "all" ||
                        boundProperty === "run" ||
                        boundProperty === "raw" ||
                        boundProperty === "first"
                      ) {
                        return async (...args: unknown[]) => {
                          signalArrived();
                          await gate;
                          const method = Reflect.get(
                            boundTarget,
                            boundProperty,
                            boundTarget
                          );
                          return await method.apply(boundTarget, args);
                        };
                      }
                      const value = Reflect.get(
                        boundTarget,
                        boundProperty,
                        boundTarget
                      );
                      return typeof value === "function"
                        ? value.bind(boundTarget)
                        : value;
                    },
                  });
                };
              }
              const value = Reflect.get(
                stmtTarget,
                stmtProperty,
                stmtTarget
              );
              return typeof value === "function"
                ? value.bind(stmtTarget)
                : value;
            },
          });
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  return {
    db: createCommerceDatabase(client as D1Database),
    arrived,
    release: releaseGate,
  };
}

describe("draft order editing", () => {
  test("sets customer, shipping and reads them back", async () => {
    const draft = await seedDraftWithItem();

    await updateDraftCustomerForStore(db, storeId, draft.order.id, {
      customerId: null,
      email: "buyer2@example.com",
    });
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 500,
      isTaxInclusive: false,
    });

    const read = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(read.cart.shippingMethods[0]?.amount).toBe(500);
    expect(read.cart.email).toBe("buyer2@example.com");
  });

  test("edits addresses and region through the cart path", async () => {
    const draft = await seedDraftWithItem();

    const withAddress = await updateDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      {
        shippingAddress: {
          firstName: "Ada",
          lastName: "Lovelace",
          address1: "1 Main St",
          city: "Test",
          countryCode: "us",
        },
        billingAddress: {
          firstName: "Ada",
          address1: "2 Billing Rd",
          city: "Test",
          countryCode: "us",
        },
      }
    );
    expect(withAddress.cart.shippingAddress?.address1).toBe("1 Main St");
    expect(withAddress.cart.billingAddress?.address1).toBe("2 Billing Rd");

    const clearedRegion = await updateDraftRegionForStore(
      db,
      storeId,
      draft.order.id,
      { regionId: null }
    );
    expect(clearedRegion.cart.regionId).toBeNull();

    const resetRegion = await updateDraftRegionForStore(
      db,
      storeId,
      draft.order.id,
      { regionId }
    );
    expect(resetRegion.cart.regionId).toBe(regionId);
  });

  test("adds and removes shipping methods and promotions", async () => {
    const draft = await seedDraftWithItem();
    const promotion = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "DRAFT10",
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const withShipping = await addDraftShippingMethodForStore(
      db,
      storeId,
      draft.order.id,
      { name: "Express", amount: 900, isTaxInclusive: false }
    );
    const methodId = withShipping.cart.shippingMethods[0]?.id;
    expect(methodId).toBeTruthy();

    const withPromotion = await applyDraftPromotionForStore(
      db,
      storeId,
      draft.order.id,
      { code: "DRAFT10" }
    );
    expect(
      withPromotion.cart.promotions.map((entry) => entry.id)
    ).toContain(promotion.id);

    const withoutPromotion = await removeDraftPromotionForStore(
      db,
      storeId,
      draft.order.id,
      promotion.id
    );
    expect(withoutPromotion.cart.promotions).toHaveLength(0);

    const withoutShipping = await deleteDraftShippingMethodForStore(
      db,
      storeId,
      draft.order.id,
      methodId!
    );
    expect(withoutShipping.cart.shippingMethods).toHaveLength(0);
  });

  test("exposes draft editing routes", async () => {
    const created = await createDraftOverHttp();
    const promotion = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "DRAFT10",
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const item = await adminRequest(
      `/orders/drafts/${created.order.id}/items`,
      {
        method: "POST",
        body: JSON.stringify({ variantId, quantity: 1 }),
      }
    );
    expect(item.status).toBe(201);

    const customer = await adminRequest(
      `/orders/drafts/${created.order.id}/customer`,
      {
        method: "POST",
        body: JSON.stringify({
          customerId: null,
          email: "buyer2@example.com",
        }),
      }
    );
    expect(customer.status).toBe(200);
    expect(
      ((await customer.json()) as DraftResponse).cart.email
    ).toBe("buyer2@example.com");

    const address = await adminRequest(
      `/orders/drafts/${created.order.id}`,
      {
        method: "POST",
        body: JSON.stringify({
          shippingAddress: {
            firstName: "Ada",
            address1: "1 Main St",
            city: "Test",
            countryCode: "us",
          },
        }),
      }
    );
    expect(address.status).toBe(200);
    expect(
      ((await address.json()) as DraftResponse).cart.shippingAddress
        ?.address1
    ).toBe("1 Main St");

    const metadataPatch = await adminRequest(
      `/orders/drafts/${created.order.id}`,
      {
        method: "POST",
        body: JSON.stringify({ metadata: { draftOrder: false } }),
      }
    );
    expect(metadataPatch.status).toBe(200);
    expect(
      ((await metadataPatch.json()) as DraftResponse).cart.metadata.draftOrder
    ).toBe(true);
    const guardedCart = await storefrontRequest(
      `/store/carts/${created.cart.id}`
    );
    expect(guardedCart.status).toBe(404);

    const region = await adminRequest(
      `/orders/drafts/${created.order.id}/region`,
      {
        method: "POST",
        body: JSON.stringify({ regionId: null }),
      }
    );
    expect(region.status).toBe(200);
    expect(
      ((await region.json()) as DraftResponse).cart.regionId
    ).toBeNull();

    const shipping = await adminRequest(
      `/orders/drafts/${created.order.id}/shipping-methods`,
      {
        method: "POST",
        body: JSON.stringify({ name: "Standard", amount: 500, isTaxInclusive: false }),
      }
    );
    expect(shipping.status).toBe(201);
    const shippingBody = (await shipping.json()) as DraftResponse;
    const methodId = shippingBody.cart.shippingMethods[0]?.id;
    expect(shippingBody.cart.shippingMethods[0]?.amount).toBe(500);

    const applied = await adminRequest(
      `/orders/drafts/${created.order.id}/promotions`,
      {
        method: "POST",
        body: JSON.stringify({ code: "DRAFT10" }),
      }
    );
    expect(applied.status).toBe(201);
    expect(
      ((await applied.json()) as DraftResponse).cart.promotions.map(
        (entry) => entry.id
      )
    ).toContain(promotion.id);

    const removedPromotion = await adminRequest(
      `/orders/drafts/${created.order.id}/promotions/${promotion.id}`,
      { method: "DELETE" }
    );
    expect(removedPromotion.status).toBe(200);
    expect(
      ((await removedPromotion.json()) as DraftResponse).cart.promotions
    ).toHaveLength(0);

    const removedShipping = await adminRequest(
      `/orders/drafts/${created.order.id}/shipping-methods/${methodId}`,
      { method: "DELETE" }
    );
    expect(removedShipping.status).toBe(200);
    expect(
      ((await removedShipping.json()) as DraftResponse).cart
        .shippingMethods
    ).toHaveLength(0);

    const crossStore = await adminRequest(
      `/orders/drafts/${created.order.id}/customer`,
      {
        method: "POST",
        body: JSON.stringify({ email: "buyer3@example.com" }),
      },
      OTHER_STORE_ID
    );
    expect(crossStore.status).toBe(404);
  });
});

describe("draft order conversion", () => {
  test("converts a draft with manual payment", async () => {
    const draft = await seedDraftWithItem();
    await updateDraftOrderForStore(db, storeId, draft.order.id, {
      shippingAddress: {
        firstName: "Ada",
        address1: "1 Main St",
        city: "Test",
        countryCode: "us",
      },
    });
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 500,
      isTaxInclusive: false,
    });

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "manual" }
    );

    expect(converted.status).toBe("completed");
    expect(converted.paymentStatus).toBe("captured");
    expect(converted.isDraftOrder).toBe(false);
    expect(converted.version).toBe(1);
    expect(converted.summary?.version).toBe(1);
    expect(converted.summary?.totals.total).toBe(4_500);
    expect(converted.items).toHaveLength(1);
    expect(converted.itemTotal).toBe(4_000);
    expect(converted.shippingTotal).toBe(500);
    expect(converted.shippingAddress?.address1).toBe("1 Main St");

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, draft.order.id));
    expect(collectionRow.status).toBe("completed");
    expect(collectionRow.amount).toBe(4_500);
    expect(collectionRow.authorizedAmount).toBe(4_500);
    expect(collectionRow.capturedAmount).toBe(4_500);

    const [paymentRow] = await db
      .select()
      .from(payment)
      .where(eq(payment.paymentCollectionId, collectionRow.id));
    expect(paymentRow.providerId).toBe("manual");
    expect(paymentRow.amount).toBe(4_500);
    expect(paymentRow.capturedAt).not.toBeNull();

    const [captureRow] = await db
      .select()
      .from(capture)
      .where(eq(capture.paymentId, paymentRow.id));
    expect(captureRow.amount).toBe(4_500);

    const cartRow = await getCartForStore(db, storeId, draft.cart.id);
    expect(cartRow.completedAt).not.toBeNull();
  });

  test("issues purchased gift cards on a manual HTTP conversion", async () => {
    const encryptionKey = "draft-conversion-gift-card-key";
    await db
      .update(product)
      .set({ isGiftcard: true })
      .where(eq(product.storeId, storeId));

    const draft = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    await addLineItemToCart(db, storeId, draft.order.cartId, {
      variantId,
      quantity: 1,
    });
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);

    const response = await app.request(
      `http://localhost/api/orders/drafts/${draft.order.id}/convert`,
      {
        method: "POST",
        headers: {
          cookie,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          payment: "manual",
          idempotencyKey: "convert-gift-card",
        }),
      },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: encryptionKey }
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { order: OrderDTO };
    expect(body.order.paymentStatus).toBe("captured");

    const cards = await db
      .select()
      .from(giftCard)
      .where(eq(giftCard.orderId, body.order.id));
    expect(cards).toHaveLength(1);
    expect(cards[0].initialAmount).toBe(body.order.total);
    expect(cards[0].lineItemId).toBe(body.order.items[0].id);
    expect(cards[0].codeCiphertext).not.toBeNull();

    // An idempotent replay after the order was deleted still answers 200; the
    // narrowed missing-order catch skips issuance instead of returning 500.
    await db
      .update(order)
      .set({ deletedAt: new Date() })
      .where(eq(order.id, body.order.id));
    const replay = await app.request(
      `http://localhost/api/orders/drafts/${draft.order.id}/convert`,
      {
        method: "POST",
        headers: {
          cookie,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          payment: "manual",
          idempotencyKey: "convert-gift-card",
        }),
      },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: encryptionKey }
    );
    expect(replay.status).toBe(200);
    expect(
      await db
        .select()
        .from(giftCard)
        .where(eq(giftCard.orderId, body.order.id))
    ).toHaveLength(1);
  });

  test("rejects a gift card draft conversion without the encryption key before any writes", async () => {
    await db
      .update(product)
      .set({ isGiftcard: true })
      .where(eq(product.storeId, storeId));

    const draft = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    await addLineItemToCart(db, storeId, draft.order.cartId, {
      variantId,
      quantity: 1,
    });
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });

    const response = await app.request(
      `http://localhost/api/orders/drafts/${draft.order.id}/convert`,
      {
        method: "POST",
        headers: {
          cookie,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          payment: "manual",
          idempotencyKey: "convert-gift-card-missing-key",
        }),
      },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: undefined }
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      type: "unexpected_state",
      code: "gift_card_encryption_required",
    });

    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, draft.order.id));
    expect(orderRow.status).toBe("draft");
    expect(orderRow.isDraftOrder).toBe(true);
    expect(
      await db
        .select()
        .from(paymentCollection)
        .where(eq(paymentCollection.orderId, draft.order.id))
    ).toHaveLength(0);
    expect(await db.select().from(payment)).toHaveLength(0);
    expect(await db.select().from(giftCard)).toHaveLength(0);
  });

  test("rejects an oversized gift card face value during draft conversion before any writes", async () => {
    await db
      .update(product)
      .set({ isGiftcard: true })
      .where(eq(product.storeId, storeId));

    const draft = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    const cartWithItem = await addLineItemToCart(
      db,
      storeId,
      draft.order.cartId,
      { variantId, quantity: 1 }
    );
    await db
      .update(cartLineItem)
      .set({ unitPrice: MAX_GIFT_CARD_AMOUNT + 1 })
      .where(eq(cartLineItem.id, cartWithItem.items[0].id));
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);

    const response = await app.request(
      `http://localhost/api/orders/drafts/${draft.order.id}/convert`,
      {
        method: "POST",
        headers: {
          cookie,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          payment: "manual",
          idempotencyKey: "convert-gift-card-oversized",
        }),
      },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: "draft-oversized-gift-card-key" }
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      type: "invalid_data",
      code: "gift_card_amount_exceeded",
    });

    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, draft.order.id));
    expect(orderRow.status).toBe("draft");
    expect(orderRow.isDraftOrder).toBe(true);
    expect(
      await db
        .select()
        .from(paymentCollection)
        .where(eq(paymentCollection.orderId, draft.order.id))
    ).toHaveLength(0);
    expect(await db.select().from(payment)).toHaveLength(0);
    expect(await db.select().from(giftCard)).toHaveLength(0);
    const cartAfter = await getCartForStore(db, storeId, draft.cart.id);
    expect(cartAfter.completedAt).toBeNull();
  });

  test("pending conversion leaves the order unpaid and creates a collection", async () => {
    const draft = await seedDraftWithItem();
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );

    expect(converted.status).toBe("pending");
    expect(converted.paymentStatus).toBe("not_paid");
    expect(converted.isDraftOrder).toBe(false);

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, draft.order.id));
    expect(collectionRow.amount).toBe(4_000);
    expect(collectionRow.status).toBe("not_paid");

    const payments = await db
      .select()
      .from(payment)
      .where(eq(payment.paymentCollectionId, collectionRow.id));
    expect(payments).toHaveLength(0);
  });

  test("replays an idempotent conversion without a second order or payment", async () => {
    const draft = await seedDraftWithItem();
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);

    const first = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "manual", idempotencyKey: "convert-key-1" }
    );
    const replay = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "manual", idempotencyKey: "convert-key-1" }
    );

    expect(replay.id).toBe(first.id);
    expect(replay.updatedAt).toBe(first.updatedAt);

    const orders = await db
      .select()
      .from(order)
      .where(eq(order.storeId, storeId));
    expect(orders).toHaveLength(1);

    const payments = await db
      .select()
      .from(payment)
      .where(eq(payment.storeId, storeId));
    expect(payments).toHaveLength(1);

    const captures = await db
      .select()
      .from(capture)
      .where(eq(capture.storeId, storeId));
    expect(captures).toHaveLength(1);
  });

  test("rejects converting a non-draft order", async () => {
    const draft = await seedDraftWithItem();
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);
    await convertDraftOrderForStore(db, storeId, draft.order.id, {
      payment: "pending",
    });

    await expect(
      convertDraftOrderForStore(db, storeId, draft.order.id, {
        payment: "pending",
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("rejects an empty draft and a draft missing shipping", async () => {
    const empty = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    await expect(
      convertDraftOrderForStore(db, storeId, empty.order.id, {
        payment: "pending",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    const unshipped = await seedDraftWithItem();
    await expect(
      convertDraftOrderForStore(db, storeId, unshipped.order.id, {
        payment: "manual",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });
  });

  test("syncs customer, region, currency and locale onto the order", async () => {
    await db.insert(region).values({
      id: "reg_draft_alt",
      storeId,
      name: "Alt US",
      currencyCode: "usd",
    });
    await db.batch([
      db.insert(customer).values({
        id: "cus_draft_old",
        storeId,
        email: "old@example.com",
      }),
      db.insert(customer).values({
        id: "cus_draft_new",
        storeId,
        email: "new@example.com",
      }),
    ] as never);

    const draft = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
      customerId: "cus_draft_old",
    });
    await updateDraftCustomerForStore(db, storeId, draft.order.id, {
      customerId: "cus_draft_new",
    });
    await updateDraftRegionForStore(db, storeId, draft.order.id, {
      regionId: "reg_draft_alt",
    });
    await updateDraftOrderForStore(db, storeId, draft.order.id, {
      locale: "fr",
    });
    await addLineItemToCart(db, storeId, draft.order.cartId, {
      variantId,
      quantity: 1,
    });
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );

    expect(converted.customerId).toBe("cus_draft_new");
    expect(converted.regionId).toBe("reg_draft_alt");
    expect(converted.currencyCode).toBe("usd");
    expect(converted.locale).toBe("fr");
    expect(converted.version).toBe(1);

    const newCustomerRead = await getOrderForBuyer(
      db,
      storeId,
      converted.id,
      { customerId: "cus_draft_new", guestToken: null }
    );
    expect(newCustomerRead.id).toBe(converted.id);

    await expect(
      getOrderForBuyer(db, storeId, converted.id, {
        customerId: "cus_draft_old",
        guestToken: null,
      })
    ).rejects.toMatchObject({ type: "not_found" });
  });

  test("consumes and releases promotion usage on conversion and cancellation", async () => {
    const campaignRow = await createCampaignForStore(
      db,
      storeId,
      createCampaignSchema.parse({
        name: "Draft conversion budget",
        budget: { type: "spend", limit: 100_000 },
      })
    );
    const promotionRow = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "USAGE10",
        status: "active",
        campaignId: campaignRow.id,
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const draft = await seedDraftWithItem();
    await applyDraftPromotionForStore(db, storeId, draft.order.id, {
      code: "USAGE10",
    });
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );
    expect(converted.discountTotal).toBe(400);

    let [promotionAfterConvert] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, promotionRow.id));
    let [campaignAfterConvert] = await db
      .select()
      .from(campaign)
      .where(eq(campaign.id, campaignRow.id));
    expect(promotionAfterConvert.used).toBe(1);
    expect(campaignAfterConvert.budgetUsed).toBe(400);

    await cancelOrderForStore(db, storeId, converted.id);

    [promotionAfterConvert] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, promotionRow.id));
    [campaignAfterConvert] = await db
      .select()
      .from(campaign)
      .where(eq(campaign.id, campaignRow.id));
    expect(promotionAfterConvert.used).toBe(0);
    expect(campaignAfterConvert.budgetUsed).toBe(0);
  });

  test("rejects captured collections and derives authorized status on pending conversion", async () => {
    const capturedDraft = await seedDraftWithItem();
    await addDraftShippingMethodForStore(db, storeId, capturedDraft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(capturedDraft.order.id);
    await db.insert(paymentCollection).values({
      id: "paycol_draft_captured",
      storeId,
      cartId: capturedDraft.cart.id,
      orderId: capturedDraft.order.id,
      currencyCode: "usd",
      amount: 4_000,
      authorizedAmount: 4_000,
      capturedAmount: 4_000,
      status: "completed",
    });

    await expect(
      convertDraftOrderForStore(db, storeId, capturedDraft.order.id, {
        payment: "pending",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const authorizedDraft = await seedDraftWithItem();
    await addDraftShippingMethodForStore(db, storeId, authorizedDraft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(authorizedDraft.order.id);
    await db.insert(paymentCollection).values({
      id: "paycol_draft_authorized",
      storeId,
      cartId: authorizedDraft.cart.id,
      orderId: authorizedDraft.order.id,
      currencyCode: "usd",
      amount: 4_000,
      authorizedAmount: 4_000,
      status: "authorized",
    });

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      authorizedDraft.order.id,
      { payment: "pending" }
    );
    expect(converted.status).toBe("pending");
    expect(converted.paymentStatus).toBe("authorized");
  });

  test("requires a shipping address for shippable lines", async () => {
    const draft = await seedDraftWithItem();
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });

    await expect(
      convertDraftOrderForStore(db, storeId, draft.order.id, {
        payment: "manual",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    const still = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(still.order.status).toBe("draft");
    expect(still.cart.completedAt).toBeNull();
    expect(still.cart.items).toHaveLength(1);
    expect(still.order.items).toHaveLength(0);
    expect(still.order.summary).toBeNull();
  });

  test("conflicts when the cart changed since the caller read it", async () => {
    const draft = await seedDraftWithItem();
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);

    const viewed = await getDraftOrderForStore(db, storeId, draft.order.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await updateDraftOrderForStore(db, storeId, draft.order.id, {
      email: "changed@example.com",
    });

    await expect(
      convertDraftOrderForStore(
        db,
        storeId,
        draft.order.id,
        { payment: "manual" },
        { expectedCartUpdatedAt: viewed.cart.updatedAt }
      )
    ).rejects.toMatchObject({ type: "conflict" });

    const still = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(still.cart.email).toBe("changed@example.com");
    expect(still.cart.completedAt).toBeNull();
    expect(still.order.items).toHaveLength(0);
  });

  test("claims the cart so concurrent conversions cannot double-materialize", async () => {
    const draft = await seedDraftWithItem();
    await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addDraftShippingAddress(draft.order.id);

    const results = await Promise.allSettled([
      convertDraftOrderForStore(db, storeId, draft.order.id, {
        payment: "pending",
      }),
      convertDraftOrderForStore(db, storeId, draft.order.id, {
        payment: "pending",
      }),
    ]);

    const fulfilled = results.filter(
      (result) => result.status === "fulfilled"
    );
    const rejected = results.filter(
      (result) => result.status === "rejected"
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      type: "conflict",
    });

    const converted = await getOrderById(db, storeId, draft.order.id);
    expect(converted.items).toHaveLength(1);
    expect(
      await db
        .select()
        .from(paymentCollection)
        .where(eq(paymentCollection.orderId, draft.order.id))
    ).toHaveLength(1);
  });

  test("reclaims a stale claim and clears its completed_at", async () => {
    const draft = await seedConvertibleDraft();
    const crashedAt = Date.now() - 10 * 60 * 1000;

    // Simulate a Worker that died after the claim (which closes the cart)
    // but before the conversion batch.
    await db
      .update(cartTable)
      .set({
        completedAt: new Date(crashedAt),
        metadata: {
          ...draft.cart.metadata,
          conversionClaim: { at: crashedAt, token: "cartclaim_crashed" },
        },
      })
      .where(eq(cartTable.id, draft.cart.id));

    const [before] = await db
      .select({ completedAt: cartTable.completedAt })
      .from(cartTable)
      .where(eq(cartTable.id, draft.cart.id));
    expect(before.completedAt?.getTime()).toBe(crashedAt);

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );

    expect(converted.status).toBe("pending");
    expect(converted.isDraftOrder).toBe(false);
    expect(converted.items).toHaveLength(1);

    const [after] = await db
      .select({
        completedAt: cartTable.completedAt,
        metadata: cartTable.metadata,
      })
      .from(cartTable)
      .where(eq(cartTable.id, draft.cart.id));
    expect(after.completedAt).not.toBeNull();
    expect(after.completedAt!.getTime()).toBeGreaterThan(crashedAt);
    expect(after.metadata?.conversionClaim).toBeUndefined();
  });

  test("blocks draft edits while a live conversion claim closes the cart", async () => {
    const draft = await seedConvertibleDraft();
    const claim = { at: Date.now(), token: "cartclaim_live" };
    await db
      .update(cartTable)
      .set({
        completedAt: new Date(claim.at),
        metadata: { ...draft.cart.metadata, conversionClaim: claim },
      })
      .where(eq(cartTable.id, draft.cart.id));

    // The claim is visible to every cart mutation path through completed_at.
    await expect(
      updateDraftOrderForStore(db, storeId, draft.order.id, {
        email: "late@example.com",
      })
    ).rejects.toMatchObject({ type: "conflict" });
    await expect(
      addLineItemToCart(db, storeId, draft.cart.id, {
        variantId,
        quantity: 1,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    await expect(
      convertDraftOrderForStore(db, storeId, draft.order.id, {
        payment: "pending",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const [cartRow] = await db
      .select({
        completedAt: cartTable.completedAt,
        metadata: cartTable.metadata,
      })
      .from(cartTable)
      .where(eq(cartTable.id, draft.cart.id));
    expect(cartRow.completedAt).not.toBeNull();
    expect(cartRow.metadata?.conversionClaim).toMatchObject(claim);

    const still = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(still.cart.items).toHaveLength(1);
    expect(still.cart.email).toBe("buyer@example.com");
    expect(still.cart.completedAt).not.toBeNull();
    // The claim is an internal handshake and never leaks through the draft
    // read, so a caller cannot echo or overwrite it.
    expect(still.cart.metadata.conversionClaim).toBeUndefined();
    expect(still.order.status).toBe("draft");
    expect(still.order.items).toHaveLength(0);
  });

  test("blocks promotion removal while a conversion claim closes the cart", async () => {
    const draft = await seedConvertibleDraft();
    const promotionRow = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "CLAIM10",
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );
    await applyDraftPromotionForStore(db, storeId, draft.order.id, {
      code: "CLAIM10",
    });

    const claim = { at: Date.now(), token: "cartclaim_promo" };
    await db
      .update(cartTable)
      .set({
        completedAt: new Date(claim.at),
        metadata: { ...draft.cart.metadata, conversionClaim: claim },
      })
      .where(eq(cartTable.id, draft.cart.id));

    const removed = await adminRequest(
      `/orders/drafts/${draft.order.id}/promotions/${promotionRow.id}`,
      { method: "DELETE" }
    );
    expect(removed.status).toBe(409);
    expect(((await removed.json()) as { type: string }).type).toBe("conflict");

    const still = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(still.cart.promotions.map((entry) => entry.id)).toContain(
      promotionRow.id
    );
    expect(still.order.status).toBe("draft");
    expect(still.order.items).toHaveLength(0);
  });

  test("refuses to delete a draft while a conversion claim closes the cart", async () => {
    const draft = await seedConvertibleDraft();
    const claim = { at: Date.now(), token: "cartclaim_delete" };
    await db
      .update(cartTable)
      .set({
        completedAt: new Date(claim.at),
        metadata: { ...draft.cart.metadata, conversionClaim: claim },
      })
      .where(eq(cartTable.id, draft.cart.id));

    const deleted = await adminRequest(`/orders/drafts/${draft.order.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(409);
    expect(((await deleted.json()) as { type: string }).type).toBe("conflict");

    const orderRow = await getOrderById(db, storeId, draft.order.id);
    expect(orderRow.status).toBe("draft");
    const [cartRow] = await db
      .select({
        completedAt: cartTable.completedAt,
        metadata: cartTable.metadata,
      })
      .from(cartTable)
      .where(eq(cartTable.id, draft.cart.id));
    expect(cartRow.completedAt).not.toBeNull();
    expect(cartRow.metadata?.conversionClaim).toMatchObject(claim);
  });

  test("does not reopen a completed cart without a claim marker", async () => {
    const draft = await seedConvertibleDraft();
    const legacyCompletedAt = new Date(Date.now() - 30 * 60 * 1000);
    await db
      .update(cartTable)
      .set({ completedAt: legacyCompletedAt })
      .where(eq(cartTable.id, draft.cart.id));

    // Pre-fix wedges have completed_at but no claim marker. They are repaired
    // deliberately rather than silently reopened by a conversion retry.
    await expect(
      convertDraftOrderForStore(db, storeId, draft.order.id, {
        payment: "pending",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const [cartRow] = await db
      .select({ completedAt: cartTable.completedAt })
      .from(cartTable)
      .where(eq(cartTable.id, draft.cart.id));
    expect(cartRow.completedAt?.getTime()).toBe(legacyCompletedAt.getTime());
    const still = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(still.order.status).toBe("draft");
    expect(still.order.items).toHaveLength(0);
  });

  test("releases the claim when the conversion batch fails", async () => {
    const draft = await seedConvertibleDraft();

    // Force the atomic batch to fail after the claim is taken. The trigger is
    // dropped in finally so a failure cannot leak into other tests.
    await env.DB.prepare(
      `create trigger trg_fail_draft_conversion
       before insert on order_line_item
       when new.order_id = '${draft.order.id}'
       begin
         select raise(abort, 'forced conversion failure');
       end`
    ).run();

    try {
      await expect(
        convertDraftOrderForStore(db, storeId, draft.order.id, {
          payment: "pending",
        })
      ).rejects.toThrow();
    } finally {
      await env.DB.prepare(
        "drop trigger if exists trg_fail_draft_conversion"
      ).run();
    }

    const [cartRow] = await db
      .select({
        completedAt: cartTable.completedAt,
        metadata: cartTable.metadata,
      })
      .from(cartTable)
      .where(eq(cartTable.id, draft.cart.id));
    expect(cartRow.completedAt).toBeNull();
    expect(cartRow.metadata?.conversionClaim).toBeUndefined();

    const still = await getDraftOrderForStore(db, storeId, draft.order.id);
    expect(still.order.status).toBe("draft");
    expect(still.order.items).toHaveLength(0);
    expect(
      await db.select().from(order).where(eq(order.cartId, draft.cart.id))
    ).toHaveLength(1);

    // The release lets the same draft convert without waiting for the TTL.
    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );
    expect(converted.status).toBe("pending");
  });

  test("surfaces a missed cart completion guard instead of success", async () => {
    const draft = await seedConvertibleDraft();

    // A writer outside the cart service bumps updated_at after the post-claim
    // read. The rest of the batch still commits (D1 does not abort on a 0-row
    // UPDATE), so the post-batch assertion must surface the inconsistency and
    // leave the claim closed.
    await env.DB.prepare(
      `create trigger trg_bump_draft_cart_updated_at
       after insert on order_line_item
       when new.order_id = '${draft.order.id}'
       begin
         update cart set updated_at = updated_at + 1000
         where id = '${draft.cart.id}';
       end`
    ).run();

    try {
      await expect(
        convertDraftOrderForStore(db, storeId, draft.order.id, {
          payment: "pending",
        })
      ).rejects.toMatchObject({ type: "unexpected_state" });
    } finally {
      await env.DB.prepare(
        "drop trigger if exists trg_bump_draft_cart_updated_at"
      ).run();
    }

    const [cartRow] = await db
      .select({
        completedAt: cartTable.completedAt,
        metadata: cartTable.metadata,
      })
      .from(cartTable)
      .where(eq(cartTable.id, draft.cart.id));
    expect(cartRow.completedAt).not.toBeNull();
    expect(cartRow.metadata?.conversionClaim).toMatchObject({
      token: expect.any(String),
    });

    // The order materialized before the missed completion; keeping the claim
    // closed prevents edits from landing on top of that snapshot.
    const materialized = await getOrderById(db, storeId, draft.order.id);
    expect(materialized.status).toBe("pending");
    await expect(
      addLineItemToCart(db, storeId, draft.cart.id, {
        variantId,
        quantity: 1,
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("a line-item insert racing the conversion claim cannot land after the snapshot", async () => {
    const draft = await seedConvertibleDraft();
    const raceVariantId = "var_draft_race";
    await db.batch([
      db.insert(productVariant).values({
        id: raceVariantId,
        storeId,
        productId: "prod_test",
        title: "Race variant",
        manageInventory: false,
      }),
      db.insert(priceSet).values({
        id: "pset_draft_race",
        storeId,
      }),
      db.insert(productVariantPriceSet).values({
        variantId: raceVariantId,
        priceSetId: "pset_draft_race",
      }),
      db.insert(price).values({
        id: "price_draft_race",
        storeId,
        priceSetId: "pset_draft_race",
        currencyCode: "usd",
        amount: 3_500,
      }),
    ]);

    const gated = gateCartChildWrite(/insert into "cart_line_item"/i);
    const addPromise = addDraftLineItemForStore(
      gated.db,
      storeId,
      draft.order.id,
      { variantId: raceVariantId, quantity: 1 }
    );
    await gated.arrived;

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );
    gated.release();

    await expect(addPromise).rejects.toMatchObject({
      type: "conflict",
      message: "Cart is already completed",
    });

    expect(converted.status).toBe("pending");
    expect(converted.items).toHaveLength(1);
    expect(converted.items[0]?.variantId).toBe(variantId);
    expect(converted.itemTotal).toBe(4_000);

    const lines = await db
      .select()
      .from(cartLineItem)
      .where(eq(cartLineItem.cartId, draft.cart.id));
    expect(lines).toHaveLength(1);
    expect(lines[0]?.variantId).toBe(variantId);
  });

  test("a shipping-method insert racing the conversion claim cannot land after the snapshot", async () => {
    const draft = await seedConvertibleDraft();
    const gated = gateCartChildWrite(
      /insert into "cart_shipping_method"/i
    );
    const addPromise = addDraftShippingMethodForStore(
      gated.db,
      storeId,
      draft.order.id,
      { name: "Express", amount: 1_500, isTaxInclusive: false }
    );
    await gated.arrived;

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );
    gated.release();

    await expect(addPromise).rejects.toMatchObject({
      type: "conflict",
      message: "Cart is already completed",
    });

    expect(converted.status).toBe("pending");
    expect(converted.shippingTotal).toBe(0);
    expect(converted.shippingMethods).toHaveLength(1);

    const methods = await db
      .select()
      .from(cartShippingMethod)
      .where(eq(cartShippingMethod.cartId, draft.cart.id));
    expect(methods).toHaveLength(1);
    expect(methods[0]?.name).toBe("Standard");
  });

  test("a promotion apply racing the conversion claim cannot land after the snapshot", async () => {
    const draft = await seedConvertibleDraft();
    await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "RACE10",
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const gated = gateCartChildWrite(/insert into "cart_promotion"/i);
    const applyPromise = applyDraftPromotionForStore(
      gated.db,
      storeId,
      draft.order.id,
      { code: "RACE10" }
    );
    await gated.arrived;

    const converted = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );
    gated.release();

    await expect(applyPromise).rejects.toMatchObject({
      type: "conflict",
      message: "Cart is already completed",
    });

    expect(converted.status).toBe("pending");
    expect(converted.discountTotal).toBe(0);
    expect(converted.items).toHaveLength(1);

    const links = await db
      .select()
      .from(cartPromotion)
      .where(eq(cartPromotion.cartId, draft.cart.id));
    expect(links).toHaveLength(0);
  });

  test("converts over HTTP and rejects a second conversion", async () => {
    const created = await createDraftOverHttp();
    await adminRequest(`/orders/drafts/${created.order.id}/items`, {
      method: "POST",
      body: JSON.stringify({ variantId, quantity: 1 }),
    });
    await adminRequest(
      `/orders/drafts/${created.order.id}/shipping-methods`,
      {
        method: "POST",
        body: JSON.stringify({ name: "Standard", amount: 0, isTaxInclusive: false }),
      }
    );
    await adminRequest(`/orders/drafts/${created.order.id}`, {
      method: "POST",
      body: JSON.stringify({
        shippingAddress: {
          firstName: "Ada",
          address1: "1 Main St",
          city: "Test",
          countryCode: "us",
        },
      }),
    });

    const converted = await adminRequest(
      `/orders/drafts/${created.order.id}/convert`,
      {
        method: "POST",
        body: JSON.stringify({ payment: "manual", noNotification: false }),
      }
    );
    expect(converted.status).toBe(200);
    const body = (await converted.json()) as { order: OrderDTO };
    expect(body.order.status).toBe("completed");
    expect(body.order.paymentStatus).toBe("captured");
    expect(body.order.noNotification).toBe(false);

    const events = await db
      .select({ eventType: outboxEvent.eventType })
      .from(outboxEvent)
      .where(eq(outboxEvent.storeId, storeId));
    const eventTypes = events.map((event) => event.eventType);
    expect(eventTypes).toContain("order.created");
    expect(eventTypes).toContain("draft_order.converted");

    const draftRead = await adminRequest(
      `/orders/drafts/${created.order.id}`
    );
    expect(draftRead.status).toBe(404);

    const again = await adminRequest(
      `/orders/drafts/${created.order.id}/convert`,
      {
        method: "POST",
        body: JSON.stringify({ payment: "manual" }),
      }
    );
    expect(again.status).toBe(409);
  });

  test("forwards expectedCartUpdatedAt over HTTP", async () => {
    const created = await createDraftOverHttp();
    await adminRequest(`/orders/drafts/${created.order.id}/items`, {
      method: "POST",
      body: JSON.stringify({ variantId, quantity: 1 }),
    });
    await adminRequest(
      `/orders/drafts/${created.order.id}/shipping-methods`,
      {
        method: "POST",
        body: JSON.stringify({
          name: "Standard",
          amount: 0,
          isTaxInclusive: false,
        }),
      }
    );
    await adminRequest(`/orders/drafts/${created.order.id}`, {
      method: "POST",
      body: JSON.stringify({
        shippingAddress: {
          firstName: "Ada",
          address1: "1 Main St",
          city: "Test",
          countryCode: "us",
        },
      }),
    });

    const invalid = await adminRequest(
      `/orders/drafts/${created.order.id}/convert`,
      {
        method: "POST",
        body: JSON.stringify({
          payment: "pending",
          expectedCartUpdatedAt: "",
        }),
      }
    );
    expect(invalid.status).toBe(400);

    const viewed = (await (
      await adminRequest(`/orders/drafts/${created.order.id}`)
    ).json()) as DraftResponse;

    await new Promise((resolve) => setTimeout(resolve, 5));
    await adminRequest(`/orders/drafts/${created.order.id}`, {
      method: "POST",
      body: JSON.stringify({ email: "changed@example.com" }),
    });

    const stale = await adminRequest(
      `/orders/drafts/${created.order.id}/convert`,
      {
        method: "POST",
        body: JSON.stringify({
          payment: "pending",
          expectedCartUpdatedAt: viewed.cart.updatedAt,
        }),
      }
    );
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { type: string }).type).toBe("conflict");

    const fresh = (await (
      await adminRequest(`/orders/drafts/${created.order.id}`)
    ).json()) as DraftResponse;
    const converted = await adminRequest(
      `/orders/drafts/${created.order.id}/convert`,
      {
        method: "POST",
        body: JSON.stringify({
          payment: "pending",
          expectedCartUpdatedAt: fresh.cart.updatedAt,
        }),
      }
    );
    expect(converted.status).toBe(200);
    const body = (await converted.json()) as { order: OrderDTO };
    expect(body.order.status).toBe("pending");
  });

});
