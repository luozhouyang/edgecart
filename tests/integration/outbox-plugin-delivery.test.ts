import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";

import worker, {
  type OutboxWorkerEnv,
} from "../../apps/edgecart/workers/outbox/src/index.ts";
import { pluginDelivery, pluginInvocation } from "../../packages/commerce/src/index.ts";
import {
  computePluginTrustHash,
  parsePluginManifest,
} from "../../packages/plugin-sdk/src/index.ts";
import {
  installPluginRelease,
  publishPluginRelease,
  type ActionHookInvocationInput,
  type ActionHookRpcResult,
} from "../../packages/plugin-runtime/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";
import type { Metadata, MetadataValue } from "../../packages/commerce/src/index.ts";

/** One kernel call plus the event payload parsed back out of its JSON. */
type KernelCall = ActionHookInvocationInput & { payload: Metadata };

const storeId = "str_test";

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function seedOrderPlugin(db: Awaited<ReturnType<typeof seedPricedVariant>>["db"]) {
  const manifest = parsePluginManifest({
    schemaVersion: 1,
    id: "acme.outbox",
    name: "Acme Outbox",
    version: "1.0.0",
    runtime: "sandboxed",
    capabilities: ["orders:read"],
    hooks: ["order:created"],
  });
  const bundle = "export default { fetch() { return new Response('ok'); } };";
  const release = await publishPluginRelease({
    db,
    manifest,
    bundleKey: "bundles/acme.outbox/1.0.0.js",
    bundleHash: await sha256Hex(bundle),
  });
  const installation = await installPluginRelease({
    db,
    storeId,
    releaseId: release.id,
    grantedCapabilities: manifest.capabilities,
    trustHash: await computePluginTrustHash(manifest),
  });
  return installation;
}

interface FakeKernel {
  calls: KernelCall[];
  invokeActionHook(
    input: ActionHookInvocationInput
  ): Promise<ActionHookRpcResult>;
}

function pluginKernel(
  calls: KernelCall[],
  outcome: "ok" | "fail" = "ok"
): FakeKernel {
  return {
    calls,
    async invokeActionHook(input): Promise<ActionHookRpcResult> {
      const payload: Metadata = JSON.parse(input.payloadJson);
      calls.push({ ...input, payload });
      return outcome === "ok"
        ? { status: "ok" }
        : { status: "failed", error: "boom" };
    },
  };
}

async function insertOrderCreatedEvent(db: OutboxWorkerEnv["DB"]) {
  const now = Date.now();
  await db
    .prepare(
      `insert into outbox_event
         (id, store_id, event_type, aggregate_type, aggregate_id, payload,
          status, attempts, available_at, created_at, updated_at)
       values (?, ?, 'order.created', 'order', ?, ?, 'pending', 0, ?, ?, ?)`
    )
    .bind(
      "obx_plugin_1",
      storeId,
      "ord_plugin_1",
      JSON.stringify({
        order_id: "ord_plugin_1",
        total: 4_000,
        currency_code: "usd",
      }),
      now - 1_000,
      now - 1_000,
      now - 1_000
    )
    .run();
}

async function runTick(workerEnv: OutboxWorkerEnv) {
  const ctx = createExecutionContext();
  const controller = createScheduledController({ cron: "* * * * *" });
  const originalLog = console.log;
  const originalError = console.error;
  const logs: string[] = [];
  console.log = (...args: MetadataValue[]) => {
    logs.push(args.map(String).join(" "));
  };
  console.error = (...args: MetadataValue[]) => {
    logs.push(args.map(String).join(" "));
  };
  try {
    await worker.scheduled(controller, workerEnv, ctx);
    await waitOnExecutionContext(ctx);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
  return logs.map((line) => {
    try {
      const entry: Metadata = JSON.parse(line);
      return entry;
    } catch {
      return { line };
    }
  });
}

beforeEach(async () => {
  await resetDatabase();
});

describe("outbox plugin action delivery", () => {
  test("drains an order event into a delivered plugin invocation", async () => {
    const { db } = await seedPricedVariant();
    const installation = await seedOrderPlugin(db);
    await insertOrderCreatedEvent(env.DB);

    const calls: KernelCall[] = [];
    const workerEnv: OutboxWorkerEnv = {
      ...env,
      // The worker only calls `invokeActionHook`; the rest of the kernel
      // Service surface is never exercised by this test double.
      PLUGIN_KERNEL: pluginKernel(calls),
    };
    const logs = await runTick(workerEnv);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      storeId,
      installId: installation.id,
      hook: "order:created",
      payload: {
        order_id: "ord_plugin_1",
        total: 4_000,
        currency_code: "usd",
      },
    });

    const deliveries = await db.select().from(pluginDelivery);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      eventId: "obx_plugin_1",
      installationId: installation.id,
      status: "delivered",
      attempts: 1,
    });
    expect(
      logs.find((entry) => entry.event === "plugin.deliver")
    ).toMatchObject({ attempted: 1, delivered: 1, failed: 0, skipped: 0 });

    // The kernel invocation was not recorded here (the fake does not write
    // plugin_invocation), but the delivery row is the durable outbox record.
    expect(await db.select().from(pluginInvocation)).toHaveLength(0);
  });

  test("keeps a plugin failure pending for retry", async () => {
    const { db } = await seedPricedVariant();
    await seedOrderPlugin(db);
    await insertOrderCreatedEvent(env.DB);

    const workerEnv: OutboxWorkerEnv = {
      ...env,
      PLUGIN_KERNEL: pluginKernel([], "fail"),
    };
    const logs = await runTick(workerEnv);

    const [delivery] = await db.select().from(pluginDelivery);
    expect(delivery.status).toBe("pending");
    expect(delivery.attempts).toBe(1);
    expect(delivery.error).toContain("boom");
    expect(delivery.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(
      logs.find((entry) => entry.event === "plugin.deliver")
    ).toMatchObject({ attempted: 1, delivered: 0, failed: 1 });
  });

  test("does not burn attempts when the kernel is unavailable", async () => {
    const { db } = await seedPricedVariant();
    await seedOrderPlugin(db);
    await insertOrderCreatedEvent(env.DB);

    const workerEnv: OutboxWorkerEnv = {
      ...env,
      PLUGIN_KERNEL: {
        async invokeActionHook() {
          throw new Error("kernel unavailable");
        },
      },
    };
    await runTick(workerEnv);

    const [delivery] = await db.select().from(pluginDelivery);
    expect(delivery.status).toBe("pending");
    expect(delivery.attempts).toBe(0);
    expect(delivery.error).toContain("kernel unavailable");
    expect(delivery.nextAttemptAt.getTime()).toBeGreaterThan(
      Date.now() + 4 * 60_000
    );
  });
});
