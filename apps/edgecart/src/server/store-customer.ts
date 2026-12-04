import { readJsonWithSchema } from "@/server/http";
import { customerAddressSchema } from "@edgecart/api-schemas";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import { requireSession } from "@/server/middlewares/session";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { CommerceError, createCustomerAddress, deleteCustomerAddress, ensureCustomerForAuthUser, entityResponse, getCustomerById, getCustomerIdByAuthUserForStore, listOrdersForStore, listResponse, parseListParams, updateCustomerAddress } from "@edgecart/commerce";
import type { CustomerAddressRequest } from "@edgecart/contract";
import { Hono, type Context } from "hono";

const router = new Hono<HonoRuntimeContext>();

/**
 * Buyer account endpoints. The publishable key identifies the store and the
 * Better Auth session identifies the buyer; the client never supplies a
 * customer id, so a buyer cannot read another buyer's data.
 */
async function currentCustomerId(
    c: Context<HonoRuntimeContext>
): Promise<string> {
    const session = c.get("session");
    if (!session) {
        throw new CommerceError("unauthorized", "Unauthorized");
    }
    const customerId = await getCustomerIdByAuthUserForStore(
        c.get("db"),
        c.get("storeId")!,
        session.user.id
    );
    if (!customerId) {
        throw new CommerceError("not_found", "Customer account not found");
    }
    return customerId;
}

async function ensureCurrentCustomer(
    c: Context<HonoRuntimeContext>
) {
    const session = c.get("session");
    if (!session) {
        throw new CommerceError("unauthorized", "Unauthorized");
    }
    const nameParts = (session.user.name ?? "").trim().split(/\s+/);
    return await ensureCustomerForAuthUser(c.get("db"), c.get("storeId")!, {
        authUserId: session.user.id,
        email: session.user.email,
        firstName: nameParts[0] || null,
        lastName: nameParts.length > 1 ? nameParts.slice(1).join(" ") : null,
    });
}

router.post(
    "/store/customer",
    requirePublishableKey,
    requireSession,
    async (c) => {
        const customer = await ensureCurrentCustomer(c);
        return c.json(entityResponse("customer", customer));
    }
);

router.get(
    "/store/customer",
    requirePublishableKey,
    requireSession,
    async (c) => {
        const session = c.get("session")!;
        const customerId = await getCustomerIdByAuthUserForStore(
            c.get("db"),
            c.get("storeId")!,
            session.user.id
        );
        if (!customerId) {
            return c.json({ customer: null });
        }
        const customer = await getCustomerById(
            c.get("db"),
            c.get("storeId")!,
            customerId
        );
        return c.json(entityResponse("customer", customer));
    }
);

router.get(
    "/store/customer/orders",
    requirePublishableKey,
    requireSession,
    async (c) => {
        const customerId = await currentCustomerId(c);
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "display_id"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });
        const result = await listOrdersForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            { customerId }
        );
        return c.json(
            listResponse("orders", result.orders, result.count, params)
        );
    }
);

router.post(
    "/store/customer/addresses",
    requirePublishableKey,
    requireSession,
    async (c) => {
        const customerId = await currentCustomerId(c);
        const address = await createCustomerAddress(
            c.get("db"),
            c.get("storeId")!,
            customerId,
            await readJsonWithSchema(c, customerAddressSchema)
        );
        return c.json(entityResponse("address", address), 201);
    }
);

router.post(
    "/store/customer/addresses/:id",
    requirePublishableKey,
    requireSession,
    async (c) => {
        const customerId = await currentCustomerId(c);
        const address = await updateCustomerAddress(
            c.get("db"),
            c.get("storeId")!,
            customerId,
            c.req.param("id"),
            await readJsonWithSchema(c, customerAddressSchema)
        );
        return c.json(entityResponse("address", address));
    }
);

router.delete(
    "/store/customer/addresses/:id",
    requirePublishableKey,
    requireSession,
    async (c) => {
        const customerId = await currentCustomerId(c);
        const id = await deleteCustomerAddress(
            c.get("db"),
            c.get("storeId")!,
            customerId,
            c.req.param("id")
        );
        return c.json({ id, object: "address", deleted: true });
    }
);

export { router };
