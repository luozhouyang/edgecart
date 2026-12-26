import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";

import {
  CommerceError,
  addCartShippingMethod,
  addLineItemToCart,
  commerceRuleSet,
  completeCartForStore,
  createCartForStore,
  errorBody,
  getCartForStore,
  isCommerceError,
  order,
  updateCartForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import type {
  CartDTO,
  CommerceRuleSetDTO,
  CommerceSimulationResponse,
} from "@edgecart/contract";
import app from "../../apps/edgecart/src/server/app.ts";
import { router as commerceRulesRouter } from "../../apps/edgecart/src/server/commerce-rules.ts";
import {
  createCheckoutRuleSetSchema,
  createDiscountRuleSetSchema,
  simulateCheckoutRulesSchema,
  simulateDiscountRulesSchema,
} from "../../packages/api-schemas/src/index.ts";
import {
  activateCommerceRuleSet,
  archiveCommerceRuleSet,
  createCommerceRuleSet,
  evaluateDiscountRules,
  getActiveCommerceRuleSet,
  getCommerceRuleSet,
  listCommerceRuleSets,
  simulateCheckoutRules,
  simulateDiscountRules,
} from "../../packages/commerce-rules/src/index.ts";
import {
  applyDiscountCartHooks,
  applyPluginCartHooks,
  validateCommerceCheckout,
} from "../../apps/edgecart/src/server/plugin-hooks.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const PASSWORD = "CommerceRules1!";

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

const BLOCK_BULK = {
  rules: [
    {
      id: "block_bulk",
      name: "Block bulk",
      when: { itemCountMin: 2 },
      then: {
        type: "block_checkout",
        reason: "Bulk orders need approval",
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
    regionId: regionId,
    currencyCode: "usd",
    email: "buyer@example.com",
  });
  await updateCartForStore(db, storeId, cart.id, {
    shippingAddress: {
      address1: "1 Test Street",
      city: "Testville",
      countryCode: "US",
    },
  });
  await addCartShippingMethod(db, storeId, cart.id, {
    name: "Standard",
    amount: 0,
    isTaxInclusive: false,
  });
  return await addLineItemToCart(db, storeId, cart.id, {
    variantId: variantId,
    quantity,
  });
}

function discountDoc() {
  return createDiscountRuleSetSchema.parse(TEN_PERCENT);
}

function checkoutDoc() {
  return createCheckoutRuleSetSchema.parse(BLOCK_BULK);
}

describe("commerce rule set versions", () => {
  test("creates discount drafts, activates, archives and keeps versions", async () => {
    const first = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      createDiscountRuleSetSchema.parse({ rules: [] }),
      "user_1"
    );
    expect(first.kind).toBe("discount");
    expect(first.version).toBe(1);
    expect(first.status).toBe("draft");
    expect(first.storeId).toBe(storeId);
    expect(first.createdBy).toBe("user_1");

    const second = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      discountDoc()
    );
    expect(second.version).toBe(2);
    expect(second.status).toBe("draft");
    expect(second.rules).toHaveLength(1);

    const activatedFirst = await activateCommerceRuleSet(
      db,
      storeId,
      "discount",
      first.id
    );
    expect(activatedFirst.status).toBe("active");

    const activated = await activateCommerceRuleSet(
      db,
      storeId,
      "discount",
      second.id
    );
    expect(activated.status).toBe("active");
    expect(
      (await getActiveCommerceRuleSet(db, storeId, "discount"))?.id
    ).toBe(second.id);
    expect(
      (await getCommerceRuleSet(db, storeId, "discount", first.id)).status
    ).toBe("archived");

    await expect(
      activateCommerceRuleSet(db, storeId, "discount", first.id)
    ).rejects.toMatchObject({ type: "conflict" });
    await expect(
      activateCommerceRuleSet(db, storeId, "discount", second.id)
    ).rejects.toMatchObject({ type: "conflict" });

    const third = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      createDiscountRuleSetSchema.parse({ rules: [] })
    );
    expect(third.version).toBe(3);
    await activateCommerceRuleSet(db, storeId, "discount", third.id);

    const versions = await listCommerceRuleSets(db, storeId, "discount");
    expect(versions.map((entry) => entry.version)).toEqual([3, 2, 1]);
    expect(versions.find((entry) => entry.id === second.id)?.status).toBe(
      "archived"
    );
    expect(versions.find((entry) => entry.id === third.id)?.status).toBe(
      "active"
    );

    const archived = await archiveCommerceRuleSet(
      db,
      storeId,
      "discount",
      third.id
    );
    expect(archived.status).toBe("archived");
    expect(
      await getActiveCommerceRuleSet(db, storeId, "discount")
    ).toBeNull();

    expect(
      (
        await archiveCommerceRuleSet(
          db,
          storeId,
          "discount",
          third.id
        )
      ).status
    ).toBe("archived");

    const fourth = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      createDiscountRuleSetSchema.parse({ rules: [] })
    );
    expect(fourth.version).toBe(4);
  });

  test("discount and checkout rule sets version and activate independently", async () => {
    const discount = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      discountDoc()
    );
    const checkout = await createCommerceRuleSet(
      db,
      storeId,
      "checkout",
      checkoutDoc()
    );
    expect(discount.version).toBe(1);
    expect(checkout.version).toBe(1);
    expect(discount.kind).toBe("discount");
    expect(checkout.kind).toBe("checkout");

    await activateCommerceRuleSet(db, storeId, "discount", discount.id);
    await activateCommerceRuleSet(db, storeId, "checkout", checkout.id);

    expect(
      (await getActiveCommerceRuleSet(db, storeId, "discount"))?.id
    ).toBe(discount.id);
    expect(
      (await getActiveCommerceRuleSet(db, storeId, "checkout"))?.id
    ).toBe(checkout.id);

    const nextCheckout = await createCommerceRuleSet(
      db,
      storeId,
      "checkout",
      createCheckoutRuleSetSchema.parse({ rules: [] })
    );
    expect(nextCheckout.version).toBe(2);
    await activateCommerceRuleSet(db, storeId, "checkout", nextCheckout.id);
    expect(
      (await getCommerceRuleSet(db, storeId, "checkout", checkout.id)).status
    ).toBe("archived");
    expect(
      (await getActiveCommerceRuleSet(db, storeId, "discount"))?.id
    ).toBe(discount.id);

    // A rule set id from the wrong kind is not visible through the other kind.
    await expect(
      getCommerceRuleSet(db, storeId, "checkout", discount.id)
    ).rejects.toMatchObject({ type: "not_found" });
  });

  test("concurrent activations still leave exactly one active rule set per kind", async () => {
    const first = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      createDiscountRuleSetSchema.parse({ rules: [] })
    );
    const second = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      discountDoc()
    );

    const results = await Promise.allSettled([
      activateCommerceRuleSet(db, storeId, "discount", first.id),
      activateCommerceRuleSet(db, storeId, "discount", second.id),
    ]);

    const all = await listCommerceRuleSets(db, storeId, "discount");
    expect(all.filter((entry) => entry.status === "active")).toHaveLength(1);
    expect(results.some((entry) => entry.status === "fulfilled")).toBe(true);
    expect(
      (await getActiveCommerceRuleSet(db, storeId, "discount"))?.status
    ).toBe("active");
  });

  test("simulates discount rules against a real cart without persisting changes", async () => {
    const cart = await openCart(2);
    expect(cart.subtotal).toBe(8_000);

    const evaluation = simulateDiscountRules(
      simulateDiscountRulesSchema.parse({
        rules: TEN_PERCENT.rules,
        cartId: cart.id,
      }),
      cart
    );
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

    const stored = await getCartForStore(db, storeId, cart.id);
    expect(stored.total).toBe(8_000);
    expect(stored.discountTotal).toBe(0);
  });

  test("simulates checkout rules and reports blocks", async () => {
    const cart = await openCart(2);
    const evaluation = simulateCheckoutRules(
      simulateCheckoutRulesSchema.parse({
        rules: BLOCK_BULK.rules,
        cartId: cart.id,
      }),
      cart
    );
    expect(evaluation.matched).toEqual(["block_bulk"]);
    expect(evaluation.dropped).toEqual([]);
    expect(evaluation.block).toEqual({
      ruleId: "block_bulk",
      reason: "Bulk orders need approval",
    });
  });
});

describe("commerce rules in the cart and checkout flow", () => {
  test("the app helper applies active discount rules on cart reads", async () => {
    const cart = await openCart(2);
    const draft = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      discountDoc()
    );
    await activateCommerceRuleSet(db, storeId, "discount", draft.id);

    const displayed = await applyDiscountCartHooks(db, { storeId, cart });
    expect(displayed.discountTotal).toBe(800);
    expect(displayed.total).toBe(7_200);
    expect(displayed.items[0].adjustments).toHaveLength(1);
    expect(displayed.items[0].adjustments[0].code).toBe("TEN");

    const throughPlugins = await applyPluginCartHooks(env, {
      db,
      storeId,
      cart,
    });
    expect(throughPlugins.total).toBe(7_200);
  });

  test("checkout rules block checkout while discounts remain visible", async () => {
    const cart = await openCart(2);
    const discountDraft = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      discountDoc()
    );
    await activateCommerceRuleSet(db, storeId, "discount", discountDraft.id);

    const checkoutDraft = await createCommerceRuleSet(
      db,
      storeId,
      "checkout",
      checkoutDoc()
    );
    await activateCommerceRuleSet(db, storeId, "checkout", checkoutDraft.id);

    const displayed = await applyPluginCartHooks(env, {
      db,
      storeId,
      cart,
    });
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
          await validateCommerceCheckout(db, { storeId, cart: current });
        },
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "checkout_rules_blocked",
      message: "Bulk orders need approval",
    });

    const orders = await db
      .select()
      .from(order)
      .where(eq(order.storeId, storeId));
    expect(orders).toHaveLength(0);
  });

  test("missing rules allow checkout and corrupted discount storage fails closed", async () => {
    const cart = await openCart(1);
    await expect(
      validateCommerceCheckout(db, { storeId, cart })
    ).resolves.toBeUndefined();

    await db.insert(commerceRuleSet).values({
      id: "cmrs_corrupted",
      storeId,
      kind: "discount",
      version: 1,
      status: "active",
      rules: [
        {
          id: "broken",
          enabled: true,
          when: {},
          then: { type: "block_checkout", reason: "corrupted" },
        },
      ],
    });

    const displayed = await applyDiscountCartHooks(db, { storeId, cart });
    expect(displayed.total).toBe(cart.total);

    await expect(
      validateCommerceCheckout(db, { storeId, cart })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "commerce_rules_invalid",
    });

    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        validateCheckout: async ({ cart: current }) => {
          await validateCommerceCheckout(db, { storeId, cart: current });
        },
      })
    ).rejects.toBeInstanceOf(CommerceError);
    expect(
      await db.select().from(order).where(eq(order.storeId, storeId))
    ).toHaveLength(0);
  });

  test("evaluation of stored discount rules matches the simulation result", async () => {
    const cart = await openCart(2);
    const draft = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      discountDoc()
    );
    await activateCommerceRuleSet(db, storeId, "discount", draft.id);

    const active = await getActiveCommerceRuleSet(db, storeId, "discount");
    expect(active).not.toBeNull();
    const parsed = createDiscountRuleSetSchema.parse({
      rules: active!.rules,
    }).rules;
    const evaluation = evaluateDiscountRules(parsed, cart);
    const simulated = simulateDiscountRules(
      simulateDiscountRulesSchema.parse({
        rules: active!.rules,
        cartId: cart.id,
      }),
      cart
    );
    expect(evaluation).toEqual(simulated);
  });
});

/**
 * The main app mounts this router; driving it directly still exercises
 * `requireSession`/`requireStore`. Attaching the same error mapping the app
 * uses keeps API status codes real.
 */
commerceRulesRouter.onError((error, c) => {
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
  return await commerceRulesRouter.request(`http://localhost${path}`, {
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

describe("commerce rules admin API", () => {
  test("saves, activates, simulates and archives discount rules through HTTP", async () => {
    const cart = await openCart(2);
    const cookie = await bootstrapOwner();

    const unauthorized = await commerceRulesRouter.request(
      "http://localhost/discount-rules",
      { headers: { "x-store-id": storeId } }
    );
    expect(unauthorized.status).toBe(401);

    const empty = await adminRequest(cookie, "/discount-rules");
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ ruleSets: [], active: null });

    const createdResponse = await adminRequest(cookie, "/discount-rules", {
      method: "POST",
      body: JSON.stringify(TEN_PERCENT),
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as {
      commerceRuleSet: CommerceRuleSetDTO;
    };
    expect(created.commerceRuleSet.kind).toBe("discount");
    expect(created.commerceRuleSet.version).toBe(1);
    expect(created.commerceRuleSet.status).toBe("draft");

    const invalidResponse = await adminRequest(cookie, "/discount-rules", {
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
    });

    const crossKindResponse = await adminRequest(cookie, "/discount-rules", {
      method: "POST",
      body: JSON.stringify(BLOCK_BULK),
    });
    expect(crossKindResponse.status).toBe(400);

    const activatedResponse = await adminRequest(
      cookie,
      `/discount-rules/${created.commerceRuleSet.id}/activate`,
      { method: "POST" }
    );
    expect(activatedResponse.status).toBe(200);
    expect(await activatedResponse.json()).toMatchObject({
      commerceRuleSet: {
        id: created.commerceRuleSet.id,
        status: "active",
      },
    });

    const simulatedResponse = await adminRequest(
      cookie,
      "/discount-rules/simulate",
      {
        method: "POST",
        body: JSON.stringify({
          ruleSetId: created.commerceRuleSet.id,
          cartId: cart.id,
        }),
      }
    );
    expect(simulatedResponse.status).toBe(200);
    const simulated =
      (await simulatedResponse.json()) as CommerceSimulationResponse;
    expect(simulated.kind).toBe("discount");
    expect(simulated.matched).toEqual(["ten_percent"]);
    expect(simulated.dropped).toEqual([]);
    expect(simulated.block).toBeNull();
    expect(simulated.adjustments[0].amount.minorUnits).toBe(800);
    expect(simulated.totals).toMatchObject({
      subtotal: 8_000,
      discountTotal: 800,
      total: 7_200,
    });

    const simulatedRulesResponse = await adminRequest(
      cookie,
      "/discount-rules/simulate",
      {
        method: "POST",
        body: JSON.stringify({ rules: TEN_PERCENT.rules, cartId: cart.id }),
      }
    );
    expect(simulatedRulesResponse.status).toBe(200);

    const foreignCartResponse = await adminRequest(
      cookie,
      "/discount-rules/simulate",
      {
        method: "POST",
        body: JSON.stringify({
          rules: TEN_PERCENT.rules,
          cartId: "cart_missing",
        }),
      }
    );
    expect(foreignCartResponse.status).toBe(404);

    const listed = (await (
      await adminRequest(cookie, "/discount-rules")
    ).json()) as {
      ruleSets: CommerceRuleSetDTO[];
      active: CommerceRuleSetDTO | null;
    };
    expect(listed.ruleSets).toHaveLength(1);
    expect(listed.active?.id).toBe(created.commerceRuleSet.id);

    const archivedResponse = await adminRequest(
      cookie,
      `/discount-rules/${created.commerceRuleSet.id}`,
      { method: "DELETE" }
    );
    expect(archivedResponse.status).toBe(200);
    expect(await archivedResponse.json()).toMatchObject({
      commerceRuleSet: { status: "archived" },
    });

    expect(
      await getActiveCommerceRuleSet(db, storeId, "discount")
    ).toBeNull();
  });

  test("manages checkout rules through HTTP without affecting discount rules", async () => {
    const cart = await openCart(2);
    const cookie = await bootstrapOwner();

    const discountCreated = await createCommerceRuleSet(
      db,
      storeId,
      "discount",
      discountDoc()
    );
    await activateCommerceRuleSet(db, storeId, "discount", discountCreated.id);

    const checkoutResponse = await adminRequest(cookie, "/checkout-rules", {
      method: "POST",
      body: JSON.stringify(BLOCK_BULK),
    });
    expect(checkoutResponse.status).toBe(201);
    const created = (await checkoutResponse.json()) as {
      commerceRuleSet: CommerceRuleSetDTO;
    };
    expect(created.commerceRuleSet.kind).toBe("checkout");
    expect(created.commerceRuleSet.version).toBe(1);

    const invalidDiscountAction = await adminRequest(
      cookie,
      "/checkout-rules",
      {
        method: "POST",
        body: JSON.stringify(TEN_PERCENT),
      }
    );
    expect(invalidDiscountAction.status).toBe(400);

    const activated = await adminRequest(
      cookie,
      `/checkout-rules/${created.commerceRuleSet.id}/activate`,
      { method: "POST" }
    );
    expect(activated.status).toBe(200);

    const simulatedResponse = await adminRequest(
      cookie,
      "/checkout-rules/simulate",
      {
        method: "POST",
        body: JSON.stringify({
          ruleSetId: created.commerceRuleSet.id,
          cartId: cart.id,
        }),
      }
    );
    expect(simulatedResponse.status).toBe(200);
    const simulated =
      (await simulatedResponse.json()) as CommerceSimulationResponse;
    expect(simulated.kind).toBe("checkout");
    expect(simulated.matched).toEqual(["block_bulk"]);
    expect(simulated.dropped).toEqual([]);
    expect(simulated.adjustments).toEqual([]);
    expect(simulated.block).toEqual({
      ruleId: "block_bulk",
      reason: "Bulk orders need approval",
    });

    expect(
      (await getActiveCommerceRuleSet(db, storeId, "discount"))?.id
    ).toBe(discountCreated.id);

    const archived = await adminRequest(
      cookie,
      `/checkout-rules/${created.commerceRuleSet.id}`,
      { method: "DELETE" }
    );
    expect(archived.status).toBe(200);
    expect(await archived.json()).toMatchObject({
      commerceRuleSet: { status: "archived" },
    });
    expect(
      await getActiveCommerceRuleSet(db, storeId, "checkout")
    ).toBeNull();
    expect(
      (await getActiveCommerceRuleSet(db, storeId, "discount"))?.id
    ).toBe(discountCreated.id);
  });
});
