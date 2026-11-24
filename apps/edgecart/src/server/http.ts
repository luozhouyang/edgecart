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
