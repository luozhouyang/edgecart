import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  addLineItemToCart,
  applyCartPromotion,
  createCartForStore,
  createCustomerSegmentForStore,
  createPromotionForStore,
  customer,
  customerStats,
  store,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createPromotionSchema } from "../../packages/api-schemas/src/index.ts";
import type { CustomerSegmentRules } from "@edgecart/contract";
import { resetDatabase, seedPricedVariant } from "./helpers";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";

const OWNER_EMAIL = "segments-owner@example.com";

let db: CommerceDatabase;
let storeId = "";
let variantId = "";
let cookie = "";

const VIP_RULES: CustomerSegmentRules = {
  match: "all",
  conditions: [
    { field: "customer.orders_count", operator: "gte", value: 2 },
  ],
};

async function adminRequest(
  path: string,
  init: RequestInit = {},
  options: { store?: string; cookie?: string } = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", options.cookie ?? cookie);
  headers.set("x-store-id", options.store ?? storeId);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(`http://localhost/api${path}`, { ...init, headers }, env);
}

async function seedCustomers(targetStoreId: string): Promise<void> {
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  await db.insert(customer).values([
    {
      id: "cus_old",
      storeId: targetStoreId,
      email: "old@example.com",
      firstName: "Old",
      lastName: "Buyer",
      createdAt: new Date(now - 2 * DAY),
    },
    {
      id: "cus_mid",
      storeId: targetStoreId,
      email: "mid@example.com",
      firstName: "Mid",
      lastName: "Buyer",
      createdAt: new Date(now - 1 * DAY),
    },
    {
      id: "cus_new",
      storeId: targetStoreId,
      email: "vip@example.com",
      firstName: "Vip",
      lastName: "Buyer",
      createdAt: new Date(now),
    },
  ]);
  await db.insert(customerStats).values([
    {
      storeId: targetStoreId,
      customerId: "cus_old",
      ordersCount: 0,
      totalSpent: 0,
    },
    {
      storeId: targetStoreId,
      customerId: "cus_mid",
      ordersCount: 1,
      totalSpent: 1_000,
    },
    {
      storeId: targetStoreId,
      customerId: "cus_new",
      ordersCount: 3,
      totalSpent: 15_000,
    },
  ]);
}

async function createSegmentOverHttp(
  body: unknown,
  options: { store?: string; cookie?: string } = {}
): Promise<Response> {
  return await adminRequest(
    "/customer-segments",
    { method: "POST", body: JSON.stringify(body) },
    options
  );
}

async function createOtherStore(): Promise<string> {
  const otherStoreId = "str_segment_other";
  await db.insert(store).values({
    id: otherStoreId,
    name: "Other store",
    handle: "other-segment-store",
  });
  await addStoreMember(otherStoreId, OWNER_EMAIL, "owner");
  return otherStoreId;
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  variantId = seeded.variantId;
  cookie = await signUpAndSignIn(OWNER_EMAIL);
  await addStoreMember(storeId, OWNER_EMAIL, "owner");
  await seedCustomers(storeId);
});

describe("customer segment HTTP API", () => {
  test("requires a session and admin role for mutations", async () => {
    const anonymous = await app.request(
      "http://localhost/api/customer-segments",
      { headers: { "x-store-id": storeId } },
      env
    );
    expect(anonymous.status).toBe(401);

    const viewerEmail = "segments-viewer@example.com";
    const viewerCookie = await signUpAndSignIn(viewerEmail);
    await addStoreMember(storeId, viewerEmail, "viewer");

    const list = await adminRequest("/customer-segments", {}, { cookie: viewerCookie });
    expect(list.status).toBe(200);

    const create = await createSegmentOverHttp(
      { name: "Blocked", rules: VIP_RULES },
      { cookie: viewerCookie }
    );
    expect(create.status).toBe(404);

    const nonMemberCookie = await signUpAndSignIn("segments-stranger@example.com");
    const hidden = await adminRequest(
      "/customer-segments",
      {},
      { cookie: nonMemberCookie }
    );
    expect(hidden.status).toBe(404);
  });

  test("lists the dynamic segments that match one customer", async () => {
    const vip = await createSegmentOverHttp({
      name: "VIP only",
      rules: VIP_RULES,
    });
    const vipBody = (await vip.json()) as {
      customerSegment: { id: string };
    };
    const vipOnly = await createSegmentOverHttp({
      name: "Old buyer",
      rules: {
        match: "all",
        conditions: [
          { field: "customer.email", operator: "eq", value: "old@example.com" },
        ],
      },
    });
    expect(vipOnly.status).toBe(201);

    const matched = await adminRequest("/customers/cus_new/segments");
    expect(matched.status).toBe(200);
    const matchedBody = (await matched.json()) as {
      customerSegments: { id: string; name: string }[];
    };
    expect(matchedBody.customerSegments).toEqual([
      expect.objectContaining({ id: vipBody.customerSegment.id, name: "VIP only" }),
    ]);

    const none = await adminRequest("/customers/cus_mid/segments");
    expect(none.status).toBe(200);
    expect(((await none.json()) as { customerSegments: unknown[] }).customerSegments).toEqual([]);

    const missing = await adminRequest("/customers/cus_missing/segments");
    expect(missing.status).toBe(404);

    const otherStore = await createOtherStore();
    const crossStore = await adminRequest("/customers/cus_new/segments", {}, { store: otherStore });
    expect(crossStore.status).toBe(404);
  });

  test("creates, lists, updates and deletes segments within a store", async () => {
    const created = await createSegmentOverHttp({
      name: "VIP",
      description: "High value buyers",
      rules: VIP_RULES,
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      customerSegment: {
        id: string;
        name: string;
        description: string | null;
        rules: CustomerSegmentRules;
      };
    };
    const segment = createdBody.customerSegment;
    expect(segment.id).toMatch(/^cusseg_/);
    expect(segment.name).toBe("VIP");
    expect(segment.description).toBe("High value buyers");
    expect(segment.rules).toEqual(VIP_RULES);

    const listed = await adminRequest("/customer-segments?order=name");
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as {
      customerSegments: { id: string }[];
      count: number;
      limit: number;
      offset: number;
    };
    expect(listedBody.count).toBe(1);
    expect(listedBody.limit).toBe(20);
    expect(listedBody.offset).toBe(0);
    expect(listedBody.customerSegments.map((row) => row.id)).toEqual([segment.id]);

    const updated = await adminRequest(`/customer-segments/${segment.id}`, {
      method: "POST",
      body: JSON.stringify({
        name: "VIP updated",
        description: null,
        rules: {
          match: "any",
          conditions: [
            { field: "customer.email", operator: "contains", value: "vip@" },
          ],
        },
      }),
    });
    expect(updated.status).toBe(200);
    const updatedBody = (await updated.json()) as {
      customerSegment: { name: string; description: string | null; rules: CustomerSegmentRules };
    };
    expect(updatedBody.customerSegment.name).toBe("VIP updated");
    expect(updatedBody.customerSegment.description).toBeNull();
    expect(updatedBody.customerSegment.rules.match).toBe("any");

    const invalid = await createSegmentOverHttp({
      name: "Empty",
      rules: { match: "all", conditions: [] },
    });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { type: string }).type).toBe("invalid_data");

    const duplicate = await createSegmentOverHttp({
      name: "VIP updated",
      rules: VIP_RULES,
    });
    expect(duplicate.status).toBe(422);
    expect(((await duplicate.json()) as { type: string }).type).toBe("duplicate_error");

    const deleted = await adminRequest(`/customer-segments/${segment.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({
      id: segment.id,
      object: "customer_segment",
      deleted: true,
    });

    const missing = await adminRequest(`/customer-segments/${segment.id}`);
    expect(missing.status).toBe(404);
  });

  test("scopes segment reads and writes to the requested store", async () => {
    const created = await createSegmentOverHttp({ name: "VIP", rules: VIP_RULES });
    expect(created.status).toBe(201);
    const { customerSegment } = (await created.json()) as {
      customerSegment: { id: string };
    };
    const otherStoreId = await createOtherStore();

    const otherList = await adminRequest(
      "/customer-segments",
      {},
      { store: otherStoreId }
    );
    expect(otherList.status).toBe(200);
    const otherBody = (await otherList.json()) as {
      customerSegments: unknown[];
      count: number;
    };
    expect(otherBody.count).toBe(0);
    expect(otherBody.customerSegments).toEqual([]);

    const crossRead = await adminRequest(
      `/customer-segments/${customerSegment.id}`,
      {},
      { store: otherStoreId }
    );
    expect(crossRead.status).toBe(404);

    const crossUpdate = await adminRequest(
      `/customer-segments/${customerSegment.id}`,
      {
        method: "POST",
        body: JSON.stringify({ name: "Hijacked" }),
      },
      { store: otherStoreId }
    );
    expect(crossUpdate.status).toBe(404);

    const crossDelete = await adminRequest(
      `/customer-segments/${customerSegment.id}`,
      { method: "DELETE" },
      { store: otherStoreId }
    );
    expect(crossDelete.status).toBe(404);

    const crossMembers = await adminRequest(
      `/customer-segments/${customerSegment.id}/customers`,
      {},
      { store: otherStoreId }
    );
    expect(crossMembers.status).toBe(404);
  });

  test("filters, sorts and partially updates segments", async () => {
    for (const name of ["Beta", "Alpha", "Gamma"]) {
      const created = await createSegmentOverHttp({ name, rules: VIP_RULES });
      expect(created.status).toBe(201);
    }

    const filtered = await adminRequest("/customer-segments?q=alp");
    expect(filtered.status).toBe(200);
    const filteredBody = (await filtered.json()) as {
      customerSegments: { id: string; name: string }[];
      count: number;
    };
    expect(filteredBody.count).toBe(1);
    expect(filteredBody.customerSegments.map((row) => row.name)).toEqual(["Alpha"]);
    const alphaId = filteredBody.customerSegments[0]!.id;

    const ascending = await adminRequest("/customer-segments?order=name");
    expect(ascending.status).toBe(200);
    const ascendingBody = (await ascending.json()) as {
      customerSegments: { name: string }[];
    };
    expect(ascendingBody.customerSegments.map((row) => row.name)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);

    const descending = await adminRequest("/customer-segments?order=-name");
    expect(descending.status).toBe(200);
    const descendingBody = (await descending.json()) as {
      customerSegments: { name: string }[];
    };
    expect(descendingBody.customerSegments.map((row) => row.name)).toEqual([
      "Gamma",
      "Beta",
      "Alpha",
    ]);

    const descriptionOnly = await adminRequest(`/customer-segments/${alphaId}`, {
      method: "POST",
      body: JSON.stringify({ description: "VIP only" }),
    });
    expect(descriptionOnly.status).toBe(200);
    const descriptionBody = (await descriptionOnly.json()) as {
      customerSegment: {
        name: string;
        description: string | null;
        rules: CustomerSegmentRules;
      };
    };
    expect(descriptionBody.customerSegment).toMatchObject({
      name: "Alpha",
      description: "VIP only",
      rules: VIP_RULES,
    });

    const nameOnly = await adminRequest(`/customer-segments/${alphaId}`, {
      method: "POST",
      body: JSON.stringify({ name: "Alpha 2" }),
    });
    expect(nameOnly.status).toBe(200);
    const nameBody = (await nameOnly.json()) as {
      customerSegment: { name: string; description: string | null };
    };
    expect(nameBody.customerSegment).toMatchObject({
      name: "Alpha 2",
      description: "VIP only",
    });

    const nextRules: CustomerSegmentRules = {
      match: "any",
      conditions: [
        { field: "customer.email", operator: "contains", value: "example.com" },
      ],
    };
    const rulesOnly = await adminRequest(`/customer-segments/${alphaId}`, {
      method: "POST",
      body: JSON.stringify({ rules: nextRules }),
    });
    expect(rulesOnly.status).toBe(200);
    const rulesBody = (await rulesOnly.json()) as {
      customerSegment: {
        name: string;
        description: string | null;
        rules: CustomerSegmentRules;
      };
    };
    expect(rulesBody.customerSegment).toMatchObject({
      name: "Alpha 2",
      description: "VIP only",
      rules: nextRules,
    });
  });

  test("previews rule counts and paginates segment members", async () => {
    const preview = await adminRequest("/customer-segments/preview", {
      method: "POST",
      body: JSON.stringify({ rules: VIP_RULES }),
    });
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as {
      count: number;
      sample: {
        id: string;
        email: string | null;
        firstName: string | null;
        lastName: string | null;
      }[];
    };
    expect(previewBody.count).toBe(1);
    expect(previewBody.sample).toEqual([
      {
        id: "cus_new",
        email: "vip@example.com",
        firstName: "Vip",
        lastName: "Buyer",
      },
    ]);

    const metafieldPreview = await adminRequest("/customer-segments/preview", {
      method: "POST",
      body: JSON.stringify({
        rules: {
          match: "all",
          conditions: [
            {
              field: "customer.metafield.profile.tier",
              operator: "eq",
              value: "vip",
            },
          ],
        },
      }),
    });
    expect(metafieldPreview.status).toBe(200);
    expect(await metafieldPreview.json()).toEqual({ count: 0, sample: [] });

    const invalidPreview = await adminRequest("/customer-segments/preview", {
      method: "POST",
      body: JSON.stringify({
        rules: {
          match: "all",
          conditions: [
            { field: "customer.unknown", operator: "eq", value: "x" },
          ],
        },
      }),
    });
    expect(invalidPreview.status).toBe(400);

    const created = await createSegmentOverHttp({
      name: "Example domain",
      rules: {
        match: "all",
        conditions: [
          { field: "customer.email", operator: "contains", value: "example.com" },
        ],
      },
    });
    expect(created.status).toBe(201);
    const { customerSegment } = (await created.json()) as {
      customerSegment: { id: string };
    };

    const firstPage = await adminRequest(
      `/customer-segments/${customerSegment.id}/customers?limit=2&offset=0`
    );
    expect(firstPage.status).toBe(200);
    const firstBody = (await firstPage.json()) as {
      customers: { id: string }[];
      count: number;
      limit: number;
      offset: number;
    };
    expect(firstBody.count).toBe(3);
    expect(firstBody.limit).toBe(2);
    expect(firstBody.offset).toBe(0);
    expect(firstBody.customers.map((row) => row.id)).toEqual([
      "cus_new",
      "cus_mid",
    ]);

    const secondPage = await adminRequest(
      `/customer-segments/${customerSegment.id}/customers?limit=2&offset=2`
    );
    expect(secondPage.status).toBe(200);
    const secondBody = (await secondPage.json()) as {
      customers: { id: string }[];
      count: number;
      limit: number;
      offset: number;
    };
    expect(secondBody.count).toBe(3);
    expect(secondBody.offset).toBe(2);
    expect(secondBody.customers.map((row) => row.id)).toEqual(["cus_old"]);

    const invalidLimit = await adminRequest(
      `/customer-segments/${customerSegment.id}/customers?limit=0`
    );
    expect(invalidLimit.status).toBe(400);
  });
});

describe("promotion customer.segment_id integration", () => {
  async function priceCartWithCode(code: string, customerId?: string) {
    const cart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
      ...(customerId ? { customerId } : {}),
    });
    await addLineItemToCart(db, storeId, cart.id, {
      variantId,
      quantity: 1,
    });
    return await applyCartPromotion(db, storeId, cart.id, { code });
  }

  async function createSegmentRulePromotion(
    segmentId: string
  ): Promise<{ status: number; body: unknown }> {
    const response = await adminRequest("/promotions", {
      method: "POST",
      body: JSON.stringify({
        code: "VIP10",
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
        rules: [
          {
            attribute: "customer.segment_id",
            operator: "eq",
            values: [segmentId],
          },
        ],
      }),
    });
    return { status: response.status, body: await response.json() };
  }

  test("applies a segment promotion only to matching members", async () => {
    const segment = await createCustomerSegmentForStore(db, storeId, {
      name: "VIP",
      rules: {
        match: "all",
        conditions: [
          { field: "customer.email", operator: "eq", value: "vip@example.com" },
        ],
      },
    });
    const created = await createSegmentRulePromotion(segment.id);
    expect(created.status).toBe(201);

    async function pricedCart(customerId?: string) {
      const cart = await createCartForStore(db, storeId, [], {
        currencyCode: "usd",
        ...(customerId ? { customerId } : {}),
      });
      await addLineItemToCart(db, storeId, cart.id, {
        variantId,
        quantity: 1,
      });
      return await applyCartPromotion(db, storeId, cart.id, { code: "VIP10" });
    }

    const memberCart = await pricedCart("cus_new");
    expect(memberCart.promotions).toHaveLength(1);
    expect(memberCart.promotions[0]).toMatchObject({ code: "VIP10", amount: 500 });
    expect(memberCart.total).toBe(4_500);

    const nonMemberCart = await pricedCart("cus_old");
    expect(nonMemberCart.promotions).toHaveLength(0);
    expect(nonMemberCart.total).toBe(5_000);

    const guestCart = await pricedCart();
    expect(guestCart.promotions).toHaveLength(0);
    expect(guestCart.total).toBe(5_000);
  });

  test("fails closed when a referenced segment is deleted for eq and negative operators", async () => {
    const segment = await createCustomerSegmentForStore(db, storeId, {
      name: "Temporary VIP",
      rules: {
        match: "all",
        conditions: [
          { field: "customer.email", operator: "eq", value: "vip@example.com" },
        ],
      },
    });
    const promotions = [
      { code: "EQSEG", operator: "eq" },
      { code: "NESEG", operator: "ne" },
      { code: "NINSEG", operator: "nin" },
    ];
    for (const promotion of promotions) {
      const response = await adminRequest("/promotions", {
        method: "POST",
        body: JSON.stringify({
          code: promotion.code,
          status: "active",
          applicationMethod: {
            type: "percentage",
            targetType: "order",
            value: 10,
          },
          rules: [
            {
              attribute: "customer.segment_id",
              operator: promotion.operator,
              values: [segment.id],
            },
          ],
        }),
      });
      expect(response.status).toBe(201);
    }

    // Before deletion a negative rule still applies only to non-members.
    expect((await priceCartWithCode("NESEG", "cus_old")).promotions).toHaveLength(1);
    expect((await priceCartWithCode("NESEG", "cus_new")).promotions).toHaveLength(0);

    const deleted = await adminRequest(`/customer-segments/${segment.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);

    for (const customerId of ["cus_new", "cus_old", undefined]) {
      for (const promotion of promotions) {
        const priced = await priceCartWithCode(promotion.code, customerId);
        expect(priced.promotions, `${promotion.code} for ${customerId ?? "guest"}`).toHaveLength(0);
        expect(priced.total).toBe(5_000);
      }
    }
  });

  test("rejects unknown and cross-store segments in promotion rules", async () => {
    const unknown = await createSegmentRulePromotion("cusseg_missing");
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({
      type: "invalid_data",
      message: "Unknown customer segment",
    });

    const otherStoreId = await createOtherStore();
    const otherSegment = await createCustomerSegmentForStore(db, otherStoreId, {
      name: "Other VIP",
      rules: VIP_RULES,
    });
    const crossStore = await createSegmentRulePromotion(otherSegment.id);
    expect(crossStore.status).toBe(400);
    expect(crossStore.body).toMatchObject({
      type: "invalid_data",
      message: "Unknown customer segment",
    });

    // Rule creation on an existing promotion goes through the same check.
    const validSegment = await createCustomerSegmentForStore(db, storeId, {
      name: "Store VIP",
      rules: VIP_RULES,
    });
    const promotion = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "RULE10",
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const unknownRule = await adminRequest(`/promotions/${promotion.id}/rules`, {
      method: "POST",
      body: JSON.stringify({
        attribute: "customer.segment_id",
        operator: "eq",
        values: ["cusseg_missing"],
      }),
    });
    expect(unknownRule.status).toBe(400);
    expect(await unknownRule.json()).toMatchObject({
      type: "invalid_data",
      message: "Unknown customer segment",
    });

    const crossStoreRule = await adminRequest(`/promotions/${promotion.id}/rules`, {
      method: "POST",
      body: JSON.stringify({
        attribute: "customer.segment_id",
        operator: "eq",
        values: [otherSegment.id],
      }),
    });
    expect(crossStoreRule.status).toBe(400);
    expect(await crossStoreRule.json()).toMatchObject({
      type: "invalid_data",
      message: "Unknown customer segment",
    });

    const validRule = await adminRequest(`/promotions/${promotion.id}/rules`, {
      method: "POST",
      body: JSON.stringify({
        attribute: "customer.segment_id",
        operator: "eq",
        values: [validSegment.id],
      }),
    });
    expect(validRule.status).toBe(201);
  });
});