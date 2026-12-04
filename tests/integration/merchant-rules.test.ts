import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";

import { CommerceError, addCartShippingMethod, addLineItemToCart, completeCartForStore, createCartForStore, errorBody, getCartForStore, isCommerceError, merchantRuleSet, order, updateCartForStore, type CommerceDatabase } from "../../packages/commerce/src/index.ts";
import type { CartDTO } from "@edgecart/contract";
import app from "../../apps/edgecart/src/server/app.ts";
import { router as merchantRulesRouter } from "../../apps/edgecart/src/server/merchant-rules.ts";
import {
  activateMerchantRuleSet,
  archiveMerchantRuleSet,
  createMerchantRuleSet,
  evaluateMerchantRules,
  getActiveMerchantRuleSet,
  getMerchantRuleSet,
  listMerchantRuleSets,
  parseMerchantRuleList,
  simulateMerchantRules,
  type MerchantRuleBlock,
  type MerchantRuleDrop,
} from "../../packages/merchant-rules/src/index.ts";
import {
  applyMerchantCartHooks,
  applyPluginCartHooks,
  validateMerchantCheckout,
} from "../../apps/edgecart/src/server/plugin-hooks.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const PASSWORD = "MerchantRules1!";

const TEN_PERCENT = {
  rules: [
    {
      id: "ten_percent",
      name: "Ten percent off",
      when: {},
      then: {
        type: "order_discount_percent",
        percent: 10,
        code: "TEN",
      },
    },
  ],
};

let db: CommerceDatabase;
let storeId = "";
let regionId = "";
let variantId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  regionId = seeded.regionId;
  variantId = seeded.variantId;
});

/** A two-unit cart at the $40 regional price: 8,000 minor units. */
async function openCart(quantity = 2): Promise<CartDTO> {
  const cart = await createCartForStore(db, storeId, [], {
    region_id: regionId,
    currency_code: "usd",
    email: "buyer@example.com",
  });
  await updateCartForStore(db, storeId, cart.id, {
    shipping_address: {
      address_1: "1 Test Street",
      city: "Testville",
      country_code: "US",
    },
  });
  await addCartShippingMethod(db, storeId, cart.id, {
    name: "Standard",
    amount: 0,
  });
  return await addLineItemToCart(db, storeId, cart.id, {
    variant_id: variantId,
    quantity,
  });
}

describe("merchant rule set versions", () => {
  test("creates drafts, activates, archives and keeps versions", async () => {
    const first = await createMerchantRuleSet(
      db,
      storeId,
      { rules: [] },
      "user_1"
    );
    expect(first.version).toBe(1);
    expect(first.status).toBe("draft");
    expect(first.store_id).toBe(storeId);
    expect(first.created_by).toBe("user_1");

    const second = await createMerchantRuleSet(db, storeId, TEN_PERCENT);
    expect(second.version).toBe(2);
    expect(second.status).toBe("draft");
    expect(second.rules).toHaveLength(1);

    const activatedFirst = await activateMerchantRuleSet(
      db,
      storeId,
      first.id
    );
    expect(activatedFirst.status).toBe("active");

    const activated = await activateMerchantRuleSet(db, storeId, second.id);
    expect(activated.status).toBe("active");
    expect((await getActiveMerchantRuleSet(db, storeId))?.id).toBe(second.id);
    expect((await getMerchantRuleSet(db, storeId, first.id)).status).toBe(
      "archived"
    );

    // Archived and already-active versions cannot be activated.
    await expect(
      activateMerchantRuleSet(db, storeId, first.id)
    ).rejects.toMatchObject({ type: "conflict" });
    await expect(
      activateMerchantRuleSet(db, storeId, second.id)
    ).rejects.toMatchObject({ type: "conflict" });

    const third = await createMerchantRuleSet(db, storeId, { rules: [] });
    expect(third.version).toBe(3);
    await activateMerchantRuleSet(db, storeId, third.id);

    const versions = await listMerchantRuleSets(db, storeId);
    expect(versions.map((entry) => entry.version)).toEqual([3, 2, 1]);
    expect(versions.find((entry) => entry.id === second.id)?.status).toBe(
      "archived"
    );
    expect(versions.find((entry) => entry.id === third.id)?.status).toBe(
      "active"
    );

    const archived = await archiveMerchantRuleSet(db, storeId, third.id);
    expect(archived.status).toBe("archived");
    expect(await getActiveMerchantRuleSet(db, storeId)).toBeNull();

    // Archiving twice is idempotent.
    expect((await archiveMerchantRuleSet(db, storeId, third.id)).status).toBe(
      "archived"
    );

    const fourth = await createMerchantRuleSet(db, storeId, { rules: [] });
    expect(fourth.version).toBe(4);
  });

  test("rejects invalid documents before they become drafts", async () => {
    await expect(
      createMerchantRuleSet(db, storeId, {
        rules: [
          {
            id: "BAD ID",
            when: {},
            then: { type: "order_discount_percent", percent: 10 },
          },
        ],
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      code: "merchant_rules_invalid",
    });
    expect(await listMerchantRuleSets(db, storeId)).toHaveLength(0);
  });

  test("concurrent activations still leave exactly one active rule set", async () => {
    const first = await createMerchantRuleSet(db, storeId, { rules: [] });
    const second = await createMerchantRuleSet(db, storeId, TEN_PERCENT);

    const results = await Promise.allSettled([
      activateMerchantRuleSet(db, storeId, first.id),
      activateMerchantRuleSet(db, storeId, second.id),
    ]);

    const all = await listMerchantRuleSets(db, storeId);
    expect(all.filter((entry) => entry.status === "active")).toHaveLength(1);
    expect(results.some((entry) => entry.status === "fulfilled")).toBe(true);
    expect((await getActiveMerchantRuleSet(db, storeId))?.status).toBe(
      "active"
    );
  });

  test("refuses to activate a draft whose stored rules are corrupted", async () => {
    await db.insert(merchantRuleSet).values({
      id: "mrs_corrupt_draft",
      storeId,
      version: 1,
      status: "draft",
      rules: [
        {
          id: "Not Valid",
          enabled: true,
          when: {},
          then: { type: "block_checkout", reason: "corrupted draft" },
        },
      ],
    });

    await expect(
      activateMerchantRuleSet(db, storeId, "mrs_corrupt_draft")
    ).rejects.toMatchObject({
      type: "invalid_data",
      code: "merchant_rules_invalid",
    });
    expect((await getMerchantRuleSet(db, storeId, "mrs_corrupt_draft")).status).toBe(
      "draft"
    );
    expect(await getActiveMerchantRuleSet(db, storeId)).toBeNull();
  });

  test("simulates a rule set against a real cart without persisting changes", async () => {
    const cart = await openCart(2);
    expect(cart.subtotal).toBe(8_000);

    const evaluation = simulateMerchantRules(TEN_PERCENT, cart);
    expect(evaluation.matched).toEqual(["ten_percent"]);
    expect(evaluation.dropped).toEqual([]);
    expect(evaluation.adjustments).toEqual([
      {
        kind: "order_discount",
        code: "TEN",
        message: "Ten percent off",
        amount: { currency: "usd", minorUnits: 800 },
      },
    ]);

    // The DB cart is untouched by simulation.
    const stored = await getCartForStore(db, storeId, cart.id);
    expect(stored.total).toBe(8_000);
    expect(stored.discount_total).toBe(0);
  });

  test("simulation reports blocks and droppable discounts", async () => {
    const cart = await openCart(2);
    const evaluation = simulateMerchantRules(
      {
        rules: [
          {
            id: "big_fixed",
            when: {},
            then: { type: "order_discount_amount", amount_minor: 900_000 },
          },
          {
            id: "blocked",
            when: { item_count_min: 2 },
            then: { type: "block_checkout", reason: "Wholesale only" },
          },
        ],
      },
      cart
    );

    expect(evaluation.adjustments).toEqual([]);
    expect(evaluation.dropped).toEqual([
      { ruleId: "big_fixed", reason: "amount_exceeds_remaining_base" },
    ]);
    expect(evaluation.block).toEqual({
      ruleId: "blocked",
      reason: "Wholesale only",
    });
  });
});

describe("merchant rules in the cart and checkout flow", () => {
  test("the app helper applies active merchant discounts on cart reads", async () => {
    const cart = await openCart(2);
    const draft = await createMerchantRuleSet(db, storeId, TEN_PERCENT);
    await activateMerchantRuleSet(db, storeId, draft.id);

    const displayed = await applyMerchantCartHooks(db, { storeId, cart });
    expect(displayed.discount_total).toBe(800);
    expect(displayed.total).toBe(7_200);
    expect(displayed.items[0].adjustments).toHaveLength(1);
    expect(displayed.items[0].adjustments[0].code).toBe("TEN");

    // The plugin hook entry point applies merchant rules even with no kernel.
    const throughPlugins = await applyPluginCartHooks(
      env,
      { db, storeId, cart }
    );
    expect(throughPlugins.total).toBe(7_200);
  });

  test("a block rule does not hide cart discounts but stops checkout", async () => {
    const cart = await openCart(2);
    const draft = await createMerchantRuleSet(db, storeId, TEN_PERCENT);
    await activateMerchantRuleSet(db, storeId, draft.id);

    // Add a blocking rule as the next version and activate it.
    const blockedDraft = await createMerchantRuleSet(db, storeId, {
      rules: [
        ...TEN_PERCENT.rules,
        {
          id: "block_bulk",
          when: { item_count_min: 2 },
          then: { type: "block_checkout", reason: "Bulk orders need approval" },
        },
      ],
    });
    await activateMerchantRuleSet(db, storeId, blockedDraft.id);

    // Display still shows the discount.
    const displayed = await applyPluginCartHooks(
      env,
      { db, storeId, cart }
    );
    expect(displayed.total).toBe(7_200);

    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        prepareCart: (current) =>
          applyPluginCartHooks(env, {
            db,
            storeId,
            cart: current,
          }),
        validateCheckout: async ({ cart: current }) => {
          await validateMerchantCheckout(db, { storeId, cart: current });
        },
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "merchant_checkout_blocked",
      message: "Bulk orders need approval",
    });

    const orders = await db
      .select()
      .from(order)
      .where(eq(order.storeId, storeId));
    expect(orders).toHaveLength(0);
  });

  test("missing rules allow checkout and corrupted storage fails closed", async () => {
    const cart = await openCart(1);
    await expect(
      validateMerchantCheckout(db, { storeId, cart })
    ).resolves.toBeUndefined();

    // A corrupted active row is skipped for display but blocks checkout.
    await db.insert(merchantRuleSet).values({
      id: "mrs_corrupted",
      storeId,
      version: 1,
      status: "active",
      rules: [
        {
          id: "Broken",
          enabled: true,
          when: {},
          then: { type: "block_checkout", reason: "corrupted" },
        },
      ],
    });

    const displayed = await applyMerchantCartHooks(db, { storeId, cart });
    expect(displayed.total).toBe(cart.total);

    await expect(
      validateMerchantCheckout(db, { storeId, cart })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "merchant_rules_invalid",
    });

    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        validateCheckout: async ({ cart: current }) => {
          await validateMerchantCheckout(db, { storeId, cart: current });
        },
      })
    ).rejects.toBeInstanceOf(CommerceError);
    expect(
      await db.select().from(order).where(eq(order.storeId, storeId))
    ).toHaveLength(0);
  });

  test("evaluation of stored rules matches the simulation result", async () => {
    const cart = await openCart(2);
    const draft = await createMerchantRuleSet(db, storeId, TEN_PERCENT);
    await activateMerchantRuleSet(db, storeId, draft.id);

    const active = await getActiveMerchantRuleSet(db, storeId);
    expect(active).not.toBeNull();
    const parsed = parseMerchantRuleList({ rules: active!.rules });
    const evaluation = evaluateMerchantRules(parsed, cart);
    const simulated = simulateMerchantRules({ rules: active!.rules }, cart);
    expect(evaluation).toEqual(simulated);
  });
});

/**
 * The main app mounts this router, but app.ts is outside this change's file
 * scope. Driving the router directly still exercises `requireSession` /
 * `requireStore`; the real app is used only to issue a session cookie.
 * Attaching the same error mapping the app uses keeps API status codes real.
 */
merchantRulesRouter.onError((error, c) => {
  if (isCommerceError(error)) {
    return c.json(
      errorBody(error.type, error.message, error.code),
      error.status as 400
    );
  }
  console.error(error);
  return c.json(errorBody("unknown_error", "Internal Server Error"), 500);
});

async function signUpAndSignIn(email: string): Promise<string> {
  const signUp = await app.request("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ email, password: PASSWORD, name: email }),
  });
  if (signUp.status !== 200) {
    throw new Error(`sign-up failed: ${await signUp.text()}`);
  }

  await env.DB.prepare("update user set email_verified = 1 where email = ?")
    .bind(email)
    .run();

  const signIn = await app.request("http://localhost/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (signIn.status !== 200) {
    throw new Error(`sign-in failed: ${await signIn.text()}`);
  }
  const match = (signIn.headers.get("set-cookie") ?? "").match(
    /better-auth\.session_token=[^;]+/
  );
  if (!match) {
    throw new Error("no session cookie issued");
  }
  return match[0];
}

async function adminRequest(
  cookie: string,
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-store-id", storeId);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await merchantRulesRouter.request(`http://localhost${path}`, {
    ...init,
    headers,
  });
}

async function bootstrapOwner() {
  const email = "rules-owner@example.com";
  const cookie = await signUpAndSignIn(email);
  await env.DB.prepare(
    "insert into store_member (id, store_id, user_id, role) values ('stmem_rules', ?, (select id from user where email = ?), 'owner')"
  )
    .bind(storeId, email)
    .run();
  return cookie;
}

describe("merchant rules admin API", () => {
  test("saves, activates, simulates and archives through HTTP", async () => {
    const cart = await openCart(2);
    const cookie = await bootstrapOwner();

    const unauthorized = await merchantRulesRouter.request(
      "http://localhost/merchant-rules",
      { headers: { "x-store-id": storeId } }
    );
    expect(unauthorized.status).toBe(401);

    const empty = await adminRequest(cookie, "/merchant-rules");
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ rule_sets: [], active: null });

    const createdResponse = await adminRequest(cookie, "/merchant-rules", {
      method: "POST",
      body: JSON.stringify(TEN_PERCENT),
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as {
      merchant_rule_set: { id: string; version: number; status: string };
    };
    expect(created.merchant_rule_set.version).toBe(1);
    expect(created.merchant_rule_set.status).toBe("draft");

    const invalidResponse = await adminRequest(cookie, "/merchant-rules", {
      method: "POST",
      body: JSON.stringify({
        rules: [
          {
            id: "Bad Id",
            when: {},
            then: { type: "order_discount_percent", percent: 10 },
          },
        ],
      }),
    });
    expect(invalidResponse.status).toBe(400);
    expect(await invalidResponse.json()).toMatchObject({
      type: "invalid_data",
      code: "merchant_rules_invalid",
    });

    const activatedResponse = await adminRequest(
      cookie,
      `/merchant-rules/${created.merchant_rule_set.id}/activate`,
      { method: "POST" }
    );
    expect(activatedResponse.status).toBe(200);
    expect(await activatedResponse.json()).toMatchObject({
      merchant_rule_set: {
        id: created.merchant_rule_set.id,
        status: "active",
      },
    });

    const simulatedResponse = await adminRequest(
      cookie,
      "/merchant-rules/simulate",
      {
        method: "POST",
        body: JSON.stringify({
          rule_set_id: created.merchant_rule_set.id,
          cart_id: cart.id,
        }),
      }
    );
    expect(simulatedResponse.status).toBe(200);
    const simulated = (await simulatedResponse.json()) as {
      matched: string[];
      dropped: MerchantRuleDrop[];
      block: MerchantRuleBlock | null;
      adjustments: { amount: { minorUnits: number } }[];
      totals: { subtotal: number; discount_total: number; total: number };
    };
    expect(simulated.matched).toEqual(["ten_percent"]);
    expect(simulated.dropped).toEqual([]);
    expect(simulated.block).toBeNull();
    expect(simulated.adjustments[0].amount.minorUnits).toBe(800);
    expect(simulated.totals).toMatchObject({
      subtotal: 8_000,
      discount_total: 800,
      total: 7_200,
    });

    const simulatedRulesResponse = await adminRequest(
      cookie,
      "/merchant-rules/simulate",
      {
        method: "POST",
        body: JSON.stringify({ rules: TEN_PERCENT.rules, cart_id: cart.id }),
      }
    );
    expect(simulatedRulesResponse.status).toBe(200);

    const foreignCartResponse = await adminRequest(
      cookie,
      "/merchant-rules/simulate",
      {
        method: "POST",
        body: JSON.stringify({
          rules: TEN_PERCENT.rules,
          cart_id: "cart_missing",
        }),
      }
    );
    expect(foreignCartResponse.status).toBe(404);

    const listed = (await (
      await adminRequest(cookie, "/merchant-rules")
    ).json()) as {
      rule_sets: { id: string; status: string }[];
      active: { id: string } | null;
    };
    expect(listed.rule_sets).toHaveLength(1);
    expect(listed.active?.id).toBe(created.merchant_rule_set.id);

    const archivedResponse = await adminRequest(
      cookie,
      `/merchant-rules/${created.merchant_rule_set.id}`,
      { method: "DELETE" }
    );
    expect(archivedResponse.status).toBe(200);
    expect(await archivedResponse.json()).toMatchObject({
      merchant_rule_set: { status: "archived" },
    });

    expect(await getActiveMerchantRuleSet(db, storeId)).toBeNull();
  });
});
