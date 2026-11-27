import { getDb } from "@/server/db";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { env } from "cloudflare:workers";
import {
    CommerceError,
    auditLog,
    drainOutboxEventsForStore,
    fanOutEmailDeliveriesForEvent,
    fanOutWebhookDeliveriesForEvent,
    listAuditLogsForStore,
    listOutboxEventsForStore,
    listResponse,
    parseListParams,
} from "@edgecart/commerce";
import { fanOutPluginDeliveriesForEvent } from "@edgecart/plugin-runtime";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readLimit(value: string | undefined): number {
    if (!value) {
        return 20;
    }
    const limit = Number(value);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new CommerceError(
            "invalid_data",
            "limit must be an integer between 1 and 100"
        );
    }
    return limit;
}

router.get("/health", async (c) => {
    try {
        await getDb()
            .select({ id: auditLog.id })
            .from(auditLog)
            .limit(1);
        return c.json({
            status: "ok",
            database: "ok",
            timestamp: new Date().toISOString(),
        });
    } catch (error) {
        console.error("Health check failed", error);
        return c.json(
            {
                status: "error",
                database: "error",
                timestamp: new Date().toISOString(),
            },
            503
        );
    }
});

router.get(
    "/audit-logs",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listAuditLogsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                resource: c.req.query("resource") || undefined,
                actorId: c.req.query("actor_id") || undefined,
            }
        );

        return c.json(
            listResponse(
                "audit_logs",
                result.auditLogs,
                result.count,
                params
            )
        );
    }
);

router.get(
    "/outbox-events",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const events = await listOutboxEventsForStore(
            c.get("db"),
            c.get("storeId")!,
            {
                status: c.req.query("status") || undefined,
                limit: readLimit(c.req.query("limit")),
            }
        );
        return c.json({ outbox_events: events });
    }
);

router.post(
    "/outbox-events/drain",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        // Draining always fans out to webhook subscribers and to the email
        // queue (the cron delivers both). When a Cloudflare Queue producer
        // binding is configured, drain also publishes each event to it;
        // without one, event delivery beyond webhooks/email is a no-op.
        const queue = (
            env as unknown as {
                OUTBOX_QUEUE?: {
                    send: (body: unknown) => Promise<void>;
                };
            }
        ).OUTBOX_QUEUE;

        const result = await drainOutboxEventsForStore(
            c.get("db"),
            c.get("storeId")!,
            readLimit(c.req.query("limit")),
            {
                deliver: async (event) => {
                    // Fan out rows before the outbox row is marked
                    // processed: a failure here keeps the event pending for
                    // the next drain. The unique indexes make a repeated
                    // drain idempotent.
                    await fanOutWebhookDeliveriesForEvent(c.get("db"), event);
                    await fanOutEmailDeliveriesForEvent(c.get("db"), event);
                    await fanOutPluginDeliveriesForEvent(c.get("db"), event);
                    await queue?.send(event);
                },
            }
        );
        return c.json(result);
    }
);

export { router };
