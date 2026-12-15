/// <reference types="@cloudflare/vitest-plugin/types" />

import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  auditLog,
  createApiKeyForStore,
  createGiftCardForStore,
  normalizeGiftCardCode,
  order,
} from "../../packages/commerce/src/index.ts";
import { createApiKeySchema } from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

// Must match the GIFT_CARD_ENCRYPTION_KEY binding in vitest.workers.config.mts.
const TEST_ENCRYPTION_KEY = "unit-test-gift-card-key";
const CLERK_EMAIL = "order-reveal@example.com";

let db: any;
let storeId = "";
let key = "";

async function publishableKey(): Promise<string> {
  await signUpAndSignIn(CLERK_EMAIL);
  await addStoreMember(storeId, CLERK_EMAIL, "viewer");
  const user = await env.DB.prepare("select id from user where email = ?")
    .bind(CLERK_EMAIL)
    .first<{ id: string }>();
  const created = await createApiKeyForStore(
    db,
    storeId,
    user!.id,
    createApiKeySchema.parse({ title: "Storefront", type: "publishable" })
  );
  return created.token;
}

async function storefrontRequest(
  path: string,
  requestKey: string | null,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (requestKey) {
    headers.set("x-publishable-api-key", requestKey);
  }
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(`http://localhost/api${path}`, {
    ...init,
    headers,
  });
}

async function seedOrderWithCards() {
  const orderId = "ord_gift_card_reveal_page";
  const guestToken = "guest-order-reveal-token";
  await db.insert(order).values({
    id: orderId,
    storeId,
    cartId: "cart_gift_card_reveal_page",
    displayId: 9_101,
    currencyCode: "usd",
    status: "completed",
    paymentStatus: "captured",
    guestToken,
  });
  const issued = [];
  for (const amount of [2_000, 3_500]) {
    issued.push(
      await createGiftCardForStore(
        db,
        storeId,
        { amount, currencyCode: "usd", orderId },
        { encryptionKey: TEST_ENCRYPTION_KEY }
      )
    );
  }
  return { orderId, guestToken, issued };
}

async function revealAudits(cardIds: string[]) {
  const rows = await db
    .select()
    .from(auditLog)
    .where(
      and(eq(auditLog.storeId, storeId), eq(auditLog.resource, "gift-cards"))
    );
  return rows.filter((row: any) => {
    if (!cardIds.includes(row.resourceId)) {
      return false;
    }
    const metadata =
      typeof row.metadata === "string"
        ? JSON.parse(row.metadata)
        : row.metadata;
    return metadata?.action === "reveal";
  });
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  key = await publishableKey();
});

describe("order gift-card reveal audit boundary", () => {
  test("loading the order page card list never reveals codes or writes audits", async () => {
    const { orderId, guestToken, issued } = await seedOrderWithCards();
    const cardIds = issued.map((entry) => entry.giftCard.id);

    for (let load = 0; load < 2; load += 1) {
      const listed = await storefrontRequest(
        `/store/orders/${orderId}/gift-cards`,
        key,
        { headers: { "x-guest-token": guestToken } }
      );
      expect(listed.status).toBe(200);
      expect(listed.headers.get("cache-control")).toContain("no-store");
      const raw = await listed.text();
      for (const entry of issued) {
        expect(raw).not.toContain(normalizeGiftCardCode(entry.code!));
      }
      const body = JSON.parse(raw) as {
        giftCards: {
          id: string;
          revealAvailable: boolean;
          codeLast4: string;
        }[];
      };
      expect(body.giftCards.map((card) => card.id)).toEqual(cardIds);
      expect(body.giftCards.every((card) => card.revealAvailable)).toBe(true);
      expect(body.giftCards.every((card) => !("code" in card))).toBe(true);
      expect(await revealAudits(cardIds)).toHaveLength(0);
    }
  });

  test("revealing one card audits only that explicit action and leaves other cards alone", async () => {
    const { orderId, guestToken, issued } = await seedOrderWithCards();
    const [first, second] = issued;
    const cardIds = [first.giftCard.id, second.giftCard.id];

    const firstReveal = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards/${first.giftCard.id}/reveal`,
      key,
      { method: "POST", headers: { "x-guest-token": guestToken } }
    );
    expect(firstReveal.status).toBe(200);
    expect(firstReveal.headers.get("cache-control")).toContain("no-store");
    const firstBody = (await firstReveal.json()) as { code: string };
    expect(normalizeGiftCardCode(firstBody.code)).toBe(
      normalizeGiftCardCode(first.code!)
    );
    expect(await revealAudits(cardIds)).toEqual([
      expect.objectContaining({
        resource: "gift-cards",
        resourceId: first.giftCard.id,
        metadata: expect.objectContaining({ action: "reveal" }),
      }),
    ]);
    expect(await revealAudits([second.giftCard.id])).toHaveLength(0);

    const secondReveal = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards/${second.giftCard.id}/reveal`,
      key,
      { method: "POST", headers: { "x-guest-token": guestToken } }
    );
    expect(secondReveal.status).toBe(200);
    const secondBody = (await secondReveal.json()) as { code: string };
    expect(normalizeGiftCardCode(secondBody.code)).toBe(
      normalizeGiftCardCode(second.code!)
    );
    expect(await revealAudits([first.giftCard.id])).toHaveLength(1);
    expect(await revealAudits([second.giftCard.id])).toHaveLength(1);
  });
});
