import { CommerceError } from "@edgecart/commerce";
import type { Context } from "hono";
import type { HonoRuntimeContext } from "@/types/hono-runtime";

const DEFAULT_JSON_BODY_BYTES = 64 * 1024;

export async function readJson<T>(
    c: Context<HonoRuntimeContext>
): Promise<T> {
    try {
        return await c.req.json<T>();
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

export async function readJsonLimited<T>(
    c: Context<HonoRuntimeContext>,
    maxBytes = DEFAULT_JSON_BODY_BYTES
): Promise<T> {
    const text = await readTextLimited(c, maxBytes);
    try {
        return JSON.parse(text) as T;
    } catch {
        throw new CommerceError(
            "invalid_data",
            "Request body must be valid JSON"
        );
    }
}

/** JSON body that must be an object, for the API's object request bodies. */
export async function readJsonObject<T extends object>(
    c: Context<HonoRuntimeContext>,
    maxBytes = DEFAULT_JSON_BODY_BYTES
): Promise<T> {
    const body = await readJsonLimited<T>(c, maxBytes);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new CommerceError(
            "invalid_data",
            "Request body must be an object"
        );
    }
    return body;
}

/**
 * Accepts `Idempotency-Key` as a body fallback for services that store the
 * key on their own row (captures/refunds). An explicit body field wins.
 */
export async function readJsonWithIdempotency<
    T extends { idempotency_key?: string },
>(c: Context<HonoRuntimeContext>): Promise<T> {
    const body = await readJson<T>(c);
    const header = c.req.header("Idempotency-Key");
    if (!header || typeof body !== "object" || Array.isArray(body)) {
        return body;
    }

    if (body.idempotency_key !== undefined) {
        return body;
    }
    return { ...body, idempotency_key: header };
}
