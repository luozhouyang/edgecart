import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  addLineItemToCart,
  cart as cartTable,
  createApiKeyForStore,
  createDraftOrderForStore,
  deleteDraftOrderForStore,
  getCartForStore,
  getDraftOrderForStore,
  getOrderById,
  listDraftOrdersForStore,
  store,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createApiKeySchema } from "../../packages/api-schemas/src/index.ts";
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
