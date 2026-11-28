import { CommerceError } from "@edgecart/commerce";
import type { Context } from "hono";
import type { HonoRuntimeContext } from "@/types/hono-runtime";

const DEFAULT_JSON_BODY_BYTES = 64 * 1024;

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
 * Reads a request body as text with a hard byte cap enforced while streaming.
 *
 * `Content-Length` is a hint, not a guarantee: a chunked request has none and
 * a client can lie. Buffering the stream through `c.req.text()` before the
 * size check would let a caller parse an arbitrarily large body, so the cap is
 * applied chunk by chunk and the reader is cancelled as soon as it is
 * exceeded.
 */
export async function readTextLimited(
    c: Context<HonoRuntimeContext>,
    maxBytes = DEFAULT_JSON_BODY_BYTES
): Promise<string> {
    const declared = Number(c.req.header("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
        throw new CommerceError("invalid_data", "Request body is too large");
    }

    const body = c.req.raw.body;
    let text = "";
    if (body) {
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let total = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel();
                throw new CommerceError(
                    "invalid_data",
                    "Request body is too large"
                );
            }
            text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
    }
    return text;
}

export async function readJsonLimited(
    c: Context<HonoRuntimeContext>,
    maxBytes = DEFAULT_JSON_BODY_BYTES
): Promise<unknown> {
    const text = await readTextLimited(c, maxBytes);
    try {
        return JSON.parse(text);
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
