import { CommerceError } from "@edgecart/commerce";
import type { Context } from "hono";
import type { HonoRuntimeContext } from "@/types/hono-runtime";

export async function readJson(
    c: Context<HonoRuntimeContext>
): Promise<unknown> {
    try {
        return await c.req.json();
    } catch {
        throw new CommerceError(
            "invalid_data",
            "Request body must be valid JSON"
        );
    }
}

/**
 * Accepts `Idempotency-Key` as a body fallback for services that store the
 * key on their own row (captures/refunds). An explicit body field wins.
 */
export async function readJsonWithIdempotency(
    c: Context<HonoRuntimeContext>
): Promise<unknown> {
    const body = await readJson(c);
    const header = c.req.header("Idempotency-Key");
    if (!header || !body || typeof body !== "object" || Array.isArray(body)) {
        return body;
    }

    const record = body as Record<string, unknown>;
    if (record.idempotency_key !== undefined) {
        return body;
    }
    return { ...record, idempotency_key: header };
}
