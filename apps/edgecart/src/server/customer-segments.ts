import { readJsonWithSchema } from "@/server/http";
import { createCustomerSegmentSchema, previewCustomerSegmentSchema, updateCustomerSegmentSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createCustomerSegmentForStore, deletedResponse, deleteCustomerSegmentForStore, entityResponse, getCustomerSegmentForStore, listCustomerSegmentMembersForStore, listCustomerSegmentsForStore, listResponse, parseListParams, previewCustomerSegmentForStore, updateCustomerSegmentForStore } from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/customer-segments",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "name"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });
        const result = await listCustomerSegmentsForStore(
            c.get("db"),
            c.get("storeId")!,
            params
        );
        return c.json(
            listResponse(
                "customerSegments",
                result.customerSegments,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/customer-segments",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createCustomerSegmentSchema);
        const segment = await createCustomerSegmentForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("customerSegment", segment), 201);
    }
);

// Registered before the /customer-segments/:id route so "preview" is never
// captured as an id.
router.post(
    "/customer-segments/preview",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const body = await readJsonWithSchema(c, previewCustomerSegmentSchema);
        const preview = await previewCustomerSegmentForStore(
            c.get("db"),
            c.get("storeId")!,
            body.rules
        );
        return c.json(preview);
    }
);

router.get(
    "/customer-segments/:id/customers",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            maxLimit: 100,
        });
        const result = await listCustomerSegmentMembersForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            { limit: params.limit, offset: params.offset }
        );
        return c.json(
            listResponse(
                "customers",
                result.customers,
                result.count,
                { limit: result.limit, offset: result.offset }
            )
        );
    }
);

router.get(
    "/customer-segments/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const segment = await getCustomerSegmentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("customerSegment", segment));
    }
);

router.post(
    "/customer-segments/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateCustomerSegmentSchema);
        const segment = await updateCustomerSegmentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("customerSegment", segment));
    }
);

router.delete(
    "/customer-segments/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteCustomerSegmentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "customer_segment"));
    }
);

export { router };
