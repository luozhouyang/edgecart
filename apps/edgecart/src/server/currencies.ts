import { requireSession } from "@/server/middlewares/session";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    listCurrencies,
    listResponse,
    parseListParams,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get("/currencies", requireSession, async (c) => {
    const params = parseListParams(c.req.query(), {
        defaultLimit: 100,
        maxLimit: 200,
        allowedOrder: ["code", "name"],
        defaultOrder: { field: "code", direction: "asc" },
    });

    const result = await listCurrencies(c.get("db"), params);
    return c.json(
        listResponse("currencies", result.currencies, result.count, params)
    );
});

export { router };
