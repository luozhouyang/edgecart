import { readJsonWithSchema } from "@/server/http";
import { createCustomerSchema, customerAddressSchema, updateCustomerSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createCustomerAddress, createCustomerForStore, deletedResponse, deleteCustomerAddress, deleteCustomerForStore, entityResponse, getCustomerAddressById, getCustomerById, listCustomerGroupsForCustomerForStore, listCustomerSegmentsForCustomerForStore, listCustomersForStore, listResponse, parseListParams, rebuildCustomerStatsForStore, updateCustomerAddress, updateCustomerForStore } from "@edgecart/commerce";
import type { CreateCustomerRequest, CustomerAddressRequest, UpdateCustomerRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readHasAccount(value: string | undefined): boolean | undefined {
    if (value === undefined || value === "") {
        return undefined;
    }
    return value === "true" || value === "1";
}

router.get(
    "/customers",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: [
                "created_at",
                "updated_at",
                "email",
                "first_name",
                "last_name",
            ],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listCustomersForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            { hasAccount: readHasAccount(c.req.query("hasAccount")) }
        );

        return c.json(
            listResponse(
                "customers",
                result.customers,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/customers",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createCustomerSchema);
        const customer = await createCustomerForStore(
            c.get("db"),
            c.get("storeId")!,
            body,
            c.get("session")!.user.id
        );
        return c.json(entityResponse("customer", customer), 201);
    }
);

router.post(
    "/customer-stats/rebuild",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const result = await rebuildCustomerStatsForStore(
            c.get("db"),
            c.get("storeId")!
        );
        return c.json(result);
    }
);

router.get(
    "/customers/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const customer = await getCustomerById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("customer", customer));
    }
);

router.get(
    "/customers/:id/segments",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const customerSegments = await listCustomerSegmentsForCustomerForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ customerSegments });
    }
);

router.get(
    "/customers/:id/groups",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const customerGroups = await listCustomerGroupsForCustomerForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ customerGroups });
    }
);

router.post(
    "/customers/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateCustomerSchema);
        const customer = await updateCustomerForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("customer", customer));
    }
);

router.delete(
    "/customers/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteCustomerForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "customer"));
    }
);

router.post(
    "/customers/:id/addresses",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, customerAddressSchema);
        const address = await createCustomerAddress(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("address", address), 201);
    }
);

router.get(
    "/customers/:id/addresses/:addressId",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const address = await getCustomerAddressById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("addressId")
        );
        return c.json(entityResponse("address", address));
    }
);

router.post(
    "/customers/:id/addresses/:addressId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, customerAddressSchema);
        const address = await updateCustomerAddress(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("addressId"),
            body
        );
        return c.json(entityResponse("address", address));
    }
);

router.delete(
    "/customers/:id/addresses/:addressId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteCustomerAddress(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("addressId")
        );
        return c.json(deletedResponse(id, "address"));
    }
);

export { router };
