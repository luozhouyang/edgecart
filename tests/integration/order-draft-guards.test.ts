import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  cart as cartTable,
  createApiKeyForStore,
  createDraftOrderForStore,
  customer,
  getDraftOrderForStore,
  order as orderTable,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createApiKeySchema } from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

/**
 * Lifecycle guards for draft orders. Drafts are admin-only until converted:
 * they must not be cancelable through the regular order route (which would
 * orphan the hidden cart) and must not be readable through the buyer order
 * read, even by the customer they are assigned to.
 */

const BUYER_EMAIL = "buyer@example.com";
const OWNER_EMAIL = "owner@example.com";

let db: CommerceDatabase;
let storeId = "";
let regionId = "";
let cookie = "";
let publishableKey = "";
let customerId = "";
let draftId = "";
let draftCartId = "";
let convertedOrderId = "";
let flaggedOrderId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  regionId = seeded.regionId;

  cookie = await signUpAndSignIn(OWNER_EMAIL);
  await addStoreMember(storeId, OWNER_EMAIL, "owner");

  const user = await env.DB.prepare(
    "select id from user where email = ?"
  )
    .bind(OWNER_EMAIL)
    .first<{ id: string }>();

  customerId = "cus_draft_guard";
  await db.insert(customer).values({
    id: customerId,
    storeId,
    email: BUYER_EMAIL,
    hasAccount: true,
    authUserId: user!.id,
  });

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

  const draft = await createDraftOrderForStore(db, storeId, {
    regionId,
    currencyCode: "usd",
    email: BUYER_EMAIL,
    customerId,
  });
  draftId = draft.order.id;
  draftCartId = draft.cart.id;

  // A converted order: same buyer, draft flag cleared.
  convertedOrderId = "ord_guard_converted";
  await db.insert(cartTable).values({
    id: "cart_guard_converted",
    storeId,
    currencyCode: "usd",
    customerId,
  });
  await db.insert(orderTable).values({
    id: convertedOrderId,
    storeId,
    cartId: "cart_guard_converted",
    displayId: 50,
    currencyCode: "usd",
    customerId,
    email: BUYER_EMAIL,
    status: "pending",
    isDraftOrder: false,
  });

  // Defensive state: a not-yet-materialized draft order row keeps the flag
  // while no longer reporting the draft status.
  flaggedOrderId = "ord_guard_flagged";
  await db.insert(cartTable).values({
    id: "cart_guard_flagged",
    storeId,
    currencyCode: "usd",
    customerId,
  });
  await db.insert(orderTable).values({
    id: flaggedOrderId,
    storeId,
    cartId: "cart_guard_flagged",
    displayId: 51,
    currencyCode: "usd",
    customerId,
    email: BUYER_EMAIL,
    status: "pending",
    isDraftOrder: true,
  });
});

async function adminRequest(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-store-id", storeId);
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
  headers.set("cookie", cookie);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(`http://localhost/api${path}`, { ...init, headers }, env);
}

describe("draft order lifecycle guards", () => {
  test("rejects canceling a draft and keeps its hidden cart", async () => {
    const res = await adminRequest(`/orders/${draftId}/cancel`, {
      method: "POST",
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as { type: string; message: string };
    expect(body.type).toBe("conflict");
    expect(body.message).toContain("DELETE /orders/drafts");

    // The rejected cancellation must not have touched the draft or its cart.
    const stillDraft = await getDraftOrderForStore(db, storeId, draftId);
    expect(stillDraft.order.status).toBe("draft");
    expect(stillDraft.cart.id).toBe(draftCartId);
  });

  test("hides drafts from the buyer order read but serves converted orders", async () => {
    const draftRead = await storefrontRequest(`/store/orders/${draftId}`);
    expect(draftRead.status).toBe(404);
    expect(((await draftRead.json()) as { type: string }).type).toBe(
      "not_found"
    );

    const flaggedRead = await storefrontRequest(
      `/store/orders/${flaggedOrderId}`
    );
    expect(flaggedRead.status).toBe(404);

    // The guard is draft-specific: the same buyer can still read their real
    // order, so the test would fail if the route rejected everything.
    const convertedRead = await storefrontRequest(
      `/store/orders/${convertedOrderId}`
    );
    expect(convertedRead.status).toBe(200);
    const body = (await convertedRead.json()) as {
      order: { id: string; status: string };
    };
    expect(body.order.id).toBe(convertedOrderId);
    expect(body.order.status).toBe("pending");
  });
});
