import { readJsonWithSchema } from "@/server/http";
import { createSalesChannelSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createSalesChannelForStore, entityResponse, listResponse, listSalesChannelsForStore, parseListParams } from "@edgecart/commerce";
import type { CreateSalesChannelRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/sales-channels",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "name"],
            defaultOrder: { field: "created_at", direction: "asc" },
        });

        const result = await listSalesChannelsForStore(
            c.get("db"),
            c.get("storeId")!,
            params
        );

        return c.json(
            listResponse(
                "sales_channels",
                result.salesChannels,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/sales-channels",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createSalesChannelSchema);
        const channel = await createSalesChannelForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("sales_channel", channel), 201);
    }
);

export { router };
