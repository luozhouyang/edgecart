import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import {
  pluginAuditLog,
  pluginInvocation,
  pluginRateLimit,
  type CommerceDatabase,
} from "../../packages/commerce-core/src/index.ts";
import {
  createPluginPublisher,
  createPluginPublisherKey,
  enforcePluginRateLimit,
  generateReleaseSigningKeyPair,
} from "../../packages/plugin-registry/src/index.ts";
import {
  purgePluginAuditLog,
  purgePluginInvocations,
  purgePluginRateLimits,
} from "../../packages/plugin-runtime/src/index.ts";
import PluginKernel from "../../apps/edgecart-plugins/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

let db: CommerceDatabase;
const now = Date.UTC(2026, 10, 28, 12, 0, 0);

beforeEach(async () => {
  await resetDatabase();
  db = testDb();
});

describe("public publisher rate limiting", () => {
  test("counts within a fixed window and resets at the next window", async () => {
    const first = await enforcePluginRateLimit(env.DB, "bucket", {
      limit: 2,
      windowMs: 60_000,
      nowMs: now,
    });
    expect(first.allowed).toBe(true);
    expect(first.remaining).toBe(1);

    const second = await enforcePluginRateLimit(env.DB, "bucket", {
      limit: 2,
      windowMs: 60_000,
      nowMs: now + 1_000,
    });
    expect(second.allowed).toBe(true);
    expect(second.remaining).toBe(0);

    const blocked = await enforcePluginRateLimit(env.DB, "bucket", {
      limit: 2,
      windowMs: 60_000,
      nowMs: now + 2_000,
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    const reset = await enforcePluginRateLimit(env.DB, "bucket", {
      limit: 2,
      windowMs: 60_000,
      nowMs: now + 60_000,
    });
    expect(reset.allowed).toBe(true);
    expect(reset.remaining).toBe(1);
  });

  test("authenticates before charging a publisher rate-limit bucket", async () => {
    const keys = await generateReleaseSigningKeyPair();
    const publisher = await createPluginPublisher(db, {
      name: "Rate Limited Publisher",
      email: null,
      homepage: null,
      publicKey: keys.publicKey,
    });
    const created = await createPluginPublisherKey(
      db,
      publisher.id,
      "maintenance-test"
    );
    const kernel = new PluginKernel({} as never, {
      DB: env.DB,
    } as never);

    const anonymous = await kernel.fetch(
      new Request("https://kernel.example/v1/publishers/me")
    );
    expect(anonymous.status).toBe(401);
    expect(await db.select().from(pluginRateLimit)).toHaveLength(0);

    const authorized = await kernel.fetch(
      new Request("https://kernel.example/v1/publishers/me", {
        headers: { authorization: `Bearer ${created.key}` },
      })
    );
    expect(authorized.status).toBe(200);
    expect(await db.select().from(pluginRateLimit)).toHaveLength(1);
  });

  test("purges expired buckets", async () => {
    await enforcePluginRateLimit(env.DB, "old", {
      limit: 1,
      windowMs: 60_000,
      nowMs: now - 3 * 24 * 60 * 60_000,
    });
    await enforcePluginRateLimit(env.DB, "new", {
      limit: 1,
      windowMs: 60_000,
      nowMs: now,
    });
    const purged = await purgePluginRateLimits(db, { nowMs: now });
    expect(purged.deleted).toBe(1);
  });
});

describe("plugin history retention", () => {
  function invocation(id: string, createdAt: Date) {
    return {
      id,
      requestId: "req_retention",
      storeId: "str_test",
      installId: "plinst_retention",
      pluginId: "acme.retention",
      pluginVersion: "1.0.0",
      hook: "cart:calculate",
      status: "ok" as const,
      createdAt,
    };
  }

  test("purges only rows older than the retention window", async () => {
    const old = new Date(now - 100 * 24 * 60 * 60_000);
    const oldAudit = new Date(now - 200 * 24 * 60 * 60_000);
    const recent = new Date(now - 10 * 24 * 60 * 60_000);
    await db.insert(pluginInvocation).values([
      invocation("pinv_old", old),
      invocation("pinv_recent", recent),
    ]);
    await db.insert(pluginAuditLog).values([
      {
        id: "paud_old",
        storeId: "str_test",
        action: "plugin.install",
        detail: {},
        createdAt: oldAudit,
      },
      {
        id: "paud_recent",
        storeId: "str_test",
        action: "plugin.install",
        detail: {},
        createdAt: recent,
      },
    ]);

    const invocations = await purgePluginInvocations(db, { nowMs: now });
    expect(invocations.deleted).toBe(1);
    expect(
      await db
        .select()
        .from(pluginInvocation)
        .where(eq(pluginInvocation.id, "pinv_recent"))
    ).toHaveLength(1);

    const audit = await purgePluginAuditLog(db, { nowMs: now });
    expect(audit.deleted).toBe(1);
    expect(
      await db
        .select()
        .from(pluginAuditLog)
        .where(eq(pluginAuditLog.id, "paud_recent"))
    ).toHaveLength(1);
  });
});
