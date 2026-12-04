import { readJsonWithSchema } from "@/server/http";
import { createFulfillmentSchema, createFulfillmentSetSchema, createServiceZoneSchema, createShippingOptionSchema, createShippingOptionTypeSchema, createShippingProfileSchema, shipFulfillmentSchema, updateShippingOptionSchema } from "@edgecart/api-schemas";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { cancelFulfillmentForStore, createFulfillmentForStore, createFulfillmentSetForStore, createServiceZoneForStore, createShippingOptionForStore, createShippingOptionTypeForStore, createShippingProfileForStore, deletedResponse, deleteShippingOptionForStore, deliverFulfillmentForStore, entityResponse, getFulfillmentForStore, getFulfillmentSetForStore, getServiceZoneForStore, getShippingOptionForStore, getShippingProfileForStore, listFulfillmentSetsForStore, listOrderFulfillmentsForStore, listResponse, listServiceZonesForStore, listShippingOptionsForStore, listShippingOptionTypesForStore, listShippingProfilesForStore, listStoreShippingOptionsForStore, parseListParams, shipFulfillmentForStore, updateShippingOptionForStore } from "@edgecart/commerce";
import type { CreateFulfillmentSetRequest, CreateServiceZoneRequest, CreateShippingOptionTypeRequest, CreateShippingProfileRequest, ShippingOptionPriceRequest, ShippingOptionRequest, CreateFulfillmentRequest, FulfillmentAddressRequest, FulfillmentItemRequest, FulfillmentLabelRequest, ShipFulfillmentRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/fulfillment-sets",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const sets = await listFulfillmentSetsForStore(
            c.get("db"),
            c.get("storeId")!
        );
        return c.json({ fulfillmentSets: sets });
    }
);

router.post(
    "/fulfillment-sets",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const set = await createFulfillmentSetForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, createFulfillmentSetSchema)
        );
        return c.json(entityResponse("fulfillmentSet", set), 201);
    }
);

router.get(
    "/fulfillment-sets/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const set = await getFulfillmentSetForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("fulfillmentSet", set));
    }
);

router.get(
    "/service-zones",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const zones = await listServiceZonesForStore(
            c.get("db"),
            c.get("storeId")!,
            { fulfillmentSetId: c.req.query("fulfillmentSetId") || undefined }
        );
        return c.json({ serviceZones: zones });
    }
);

router.post(
    "/service-zones",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const zone = await createServiceZoneForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, createServiceZoneSchema)
        );
        return c.json(entityResponse("serviceZone", zone), 201);
    }
);

router.get(
    "/service-zones/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const zone = await getServiceZoneForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("serviceZone", zone));
    }
);

router.get(
    "/shipping-profiles",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const profiles = await listShippingProfilesForStore(
            c.get("db"),
            c.get("storeId")!
        );
        return c.json({ shippingProfiles: profiles });
    }
);

router.post(
    "/shipping-profiles",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const profile = await createShippingProfileForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, createShippingProfileSchema)
        );
        return c.json(entityResponse("shippingProfile", profile), 201);
    }
);

router.get(
    "/shipping-profiles/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const profile = await getShippingProfileForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("shippingProfile", profile));
    }
);

router.get(
    "/shipping-option-types",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const types = await listShippingOptionTypesForStore(
            c.get("db"),
            c.get("storeId")!
        );
        return c.json({ shippingOptionTypes: types });
    }
);

router.post(
    "/shipping-option-types",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const type = await createShippingOptionTypeForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, createShippingOptionTypeSchema)
        );
        return c.json(entityResponse("shippingOptionType", type), 201);
    }
);

router.get(
    "/shipping-options",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "name"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listShippingOptionsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                serviceZoneId:
                    c.req.query("serviceZoneId") || undefined,
                shippingProfileId:
                    c.req.query("shippingProfileId") || undefined,
                providerId: c.req.query("providerId") || undefined,
            }
        );

        return c.json(
            listResponse(
                "shippingOptions",
                result.shippingOptions,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/shipping-options",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const option = await createShippingOptionForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, createShippingOptionSchema)
        );
        return c.json(entityResponse("shippingOption", option), 201);
    }
);

router.get(
    "/shipping-options/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const option = await getShippingOptionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("shippingOption", option));
    }
);

router.post(
    "/shipping-options/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const option = await updateShippingOptionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, updateShippingOptionSchema)
        );
        return c.json(entityResponse("shippingOption", option));
    }
);

router.delete(
    "/shipping-options/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deleteShippingOptionForStore(
            c.get("db"),
            c.get("storeId")!,
            id
        );
        return c.json(deletedResponse(id, "shipping_option"));
    }
);

router.get(
    "/store/shipping-options",
    requirePublishableKey,
    async (c) => {
        const options = await listStoreShippingOptionsForStore(
            c.get("db"),
            c.get("storeId")!,
            {
                cartId: c.req.query("cartId") || undefined,
                countryCode: c.req.query("countryCode") || undefined,
                currencyCode: c.req.query("currencyCode") || undefined,
                regionId: c.req.query("regionId") || undefined,
            }
        );
        return c.json({ shippingOptions: options });
    }
);

router.get(
    "/orders/:id/fulfillments",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const result = await listOrderFulfillmentsForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ fulfillments: result.fulfillments });
    }
);

router.post(
    "/orders/:id/fulfillments",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const fulfillment = await createFulfillmentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, createFulfillmentSchema),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("fulfillment", fulfillment), 201);
    }
);

router.get(
    "/fulfillments/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const fulfillment = await getFulfillmentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("fulfillment", fulfillment));
    }
);

router.post(
    "/fulfillments/:id/ship",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const fulfillment = await shipFulfillmentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, shipFulfillmentSchema),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("fulfillment", fulfillment));
    }
);

router.post(
    "/fulfillments/:id/deliver",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const fulfillment = await deliverFulfillmentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("fulfillment", fulfillment));
    }
);

router.post(
    "/fulfillments/:id/cancel",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const fulfillment = await cancelFulfillmentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("fulfillment", fulfillment));
    }
);

export { router };
