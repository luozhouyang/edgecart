import { beforeEach, describe, expect, test } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import { currency, store } from "../../packages/commerce/src/index.ts";
import { signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, testDb } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
  await testDb().insert(currency).values({
    code: "usd",
    symbol: "$",
    symbolNative: "$",
    name: "US Dollar",
    decimalDigits: 2,
  });
});

function bootstrap(cookie?: string) {
  return app.request("http://localhost/api/stores/bootstrap", {
    method: "POST",
    headers: {
      Accept: "application/json",
      Origin: "http://localhost:3000",
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });
}

describe("POST /api/stores/bootstrap", () => {
  test("requires a session", async () => {
    const res = await bootstrap();
    expect(res.status).toBe(401);
  });

  test("creates one store for the first admin and reuses it", async () => {
    const cookie = await signUpAndSignIn("owner@example.com");

    const first = await bootstrap(cookie);
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as {
      store: { id: string; name: string; handle: string };
      role: string;
      created: boolean;
    };
    expect(firstBody.role).toBe("owner");
    expect(firstBody.created).toBe(true);
    expect(firstBody.store.name).toBe("My Store");
    expect(firstBody.store.handle).toBe("my-store");

    const second = await bootstrap(cookie);
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      store: { id: string };
      created: boolean;
    };
    expect(secondBody.created).toBe(false);
    expect(secondBody.store.id).toBe(firstBody.store.id);

    const db = testDb();
    const stores = await db.select({ id: store.id }).from(store);
    expect(stores).toHaveLength(1);

    const list = await app.request("http://localhost/api/stores", {
      headers: { Cookie: cookie },
    });
    const listBody = (await list.json()) as { count: number };
    expect(listBody.count).toBe(1);
  });

  test("does not add a second signed-in user to an existing store", async () => {
    const ownerCookie = await signUpAndSignIn("owner@example.com");
    await bootstrap(ownerCookie);

    const otherCookie = await signUpAndSignIn("other@example.com");
    const res = await bootstrap(otherCookie);

    // The route keeps the membership failure a 403 even though the shared
    // `not_allowed` error type maps to 400; the code is the stable contract
    // the admin uses to show the membership-required state.
    expect(res.status).toBe(403);
    const body = (await res.json()) as { type: string; code?: string };
    expect(body.type).toBe("not_allowed");
    expect(body.code).toBe("store_membership_required");

    const list = await app.request("http://localhost/api/stores", {
      headers: { Cookie: otherCookie },
    });
    const listBody = (await list.json()) as { count: number };
    expect(listBody.count).toBe(0);

    const stores = await testDb().select({ id: store.id }).from(store);
    expect(stores).toHaveLength(1);
  });
});
