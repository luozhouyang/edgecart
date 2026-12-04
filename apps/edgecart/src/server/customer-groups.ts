import { readJsonWithSchema } from "@/server/http";
import { createCustomerGroupSchema, updateCustomerGroupMembersSchema, updateCustomerGroupSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createCustomerGroupForStore, deletedResponse, deleteCustomerGroupForStore, entityResponse, getCustomerGroupForStore, listCustomerGroupCustomerIdsForStore, listCustomerGroupsForStore, listResponse, parseListParams, updateCustomerGroupForStore, updateCustomerGroupMembersForStore } from "@edgecart/commerce";
import type { CreateCustomerGroupRequest, UpdateCustomerGroupMembersRequest, UpdateCustomerGroupRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/customer-groups",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "name"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listCustomerGroupsForStore(
            c.get("db"),
            c.get("storeId")!,
            params
        );

        return c.json(
            listResponse(
                "customer_groups",
                result.customerGroups,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/customer-groups",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createCustomerGroupSchema);
        const group = await createCustomerGroupForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("customer_group", group), 201);
    }
);

router.get(
    "/customer-groups/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const group = await getCustomerGroupForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("customer_group", group));
    }
);

router.post(
    "/customer-groups/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateCustomerGroupSchema);
        const group = await updateCustomerGroupForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("customer_group", group));
    }
);

router.delete(
    "/customer-groups/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteCustomerGroupForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "customer_group"));
    }
);

router.get(
    "/customer-groups/:id/customers",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const customerIds = await listCustomerGroupCustomerIdsForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({
            customer_ids: customerIds,
            count: customerIds.length,
        });
    }
);

router.post(
    "/customer-groups/:id/customers",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateCustomerGroupMembersSchema);
        const group = await updateCustomerGroupMembersForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("customer_group", group));
    }
);

export { router };
