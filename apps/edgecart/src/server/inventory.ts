import { readJsonWithSchema } from "@/server/http";
import { adjustInventoryLevelSchema, createInventoryItemSchema, createReservationSchema, createStockLocationSchema, inventoryLevelSchema, updateInventoryItemSchema, updateStockLocationSchema, variantInventoryLinkSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { adjustInventoryLevelForStore, createInventoryItemForStore, createReservationForStore, createStockLocationForStore, deletedResponse, deleteInventoryItemForStore, deleteReservationForStore, deleteStockLocationForStore, entityResponse, getInventoryItemById, getReservationById, getStockLocationById, linkVariantInventoryItem, listInventoryItemsForStore, listReservationsForStore, listResponse, listStockLocationsForStore, listVariantsForInventoryItemForStore, parseListParams, setInventoryLevelForItem, unlinkVariantInventoryItem, updateInventoryItemForStore, updateStockLocationForStore } from "@edgecart/commerce";
import type { CreateInventoryItemRequest, CreateReservationRequest, CreateStockLocationRequest, InventoryLevelRequest, UpdateInventoryItemRequest, UpdateStockLocationRequest, VariantInventoryLinkRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/stock-locations",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "name"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listStockLocationsForStore(
            c.get("db"),
            c.get("storeId")!,
            params
        );

        return c.json(
            listResponse(
                "stockLocations",
                result.stockLocations,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/stock-locations",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createStockLocationSchema);
        const location = await createStockLocationForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("stockLocation", location), 201);
    }
);

router.get(
    "/stock-locations/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const location = await getStockLocationById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("stockLocation", location));
    }
);

router.post(
    "/stock-locations/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateStockLocationSchema);
        const location = await updateStockLocationForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("stockLocation", location));
    }
);

router.delete(
    "/stock-locations/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteStockLocationForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "stock_location"));
    }
);

router.get(
    "/inventory-items",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "title", "sku"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listInventoryItemsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            { locationId: c.req.query("locationId") || undefined }
        );

        return c.json(
            listResponse(
                "inventoryItems",
                result.inventoryItems,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/inventory-items",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createInventoryItemSchema);
        const item = await createInventoryItemForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("inventoryItem", item), 201);
    }
);

router.get(
    "/inventory-items/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const item = await getInventoryItemById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("inventoryItem", item));
    }
);

router.get(
    "/inventory-items/:id/variants",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const variants = await listVariantsForInventoryItemForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ variants });
    }
);

router.post(
    "/inventory-items/:id/location-levels",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, inventoryLevelSchema);
        const level = await setInventoryLevelForItem(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("inventoryLevel", level));
    }
);

router.post(
    "/inventory-items/:id/location-levels/:locationId/adjust",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, adjustInventoryLevelSchema);
        const level = await adjustInventoryLevelForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("locationId"),
            body.delta
        );
        return c.json(entityResponse("inventoryLevel", level));
    }
);

router.post(
    "/inventory-items/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateInventoryItemSchema);
        const item = await updateInventoryItemForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("inventoryItem", item));
    }
);

router.delete(
    "/inventory-items/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteInventoryItemForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "inventory_item"));
    }
);

router.get(
    "/reservations",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listReservationsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                inventoryItemId:
                    c.req.query("inventoryItemId") || undefined,
                locationId: c.req.query("locationId") || undefined,
            }
        );

        return c.json(
            listResponse(
                "reservations",
                result.reservations,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/reservations",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createReservationSchema);
        const reservation = await createReservationForStore(
            c.get("db"),
            c.get("storeId")!,
            body,
            c.get("session")!.user.id
        );
        return c.json(entityResponse("reservation", reservation), 201);
    }
);

router.get(
    "/reservations/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const reservation = await getReservationById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("reservation", reservation));
    }
);

router.delete(
    "/reservations/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteReservationForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "reservation"));
    }
);

router.post(
    "/products/:id/variants/:variantId/inventory-items",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, variantInventoryLinkSchema);
        const link = await linkVariantInventoryItem(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("variantId"),
            body
        );
        return c.json(entityResponse("inventoryItemLink", link), 201);
    }
);

router.delete(
    "/products/:id/variants/:variantId/inventory-items/:inventoryItemId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await unlinkVariantInventoryItem(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("variantId"),
            c.req.param("inventoryItemId")
        );
        return c.json(deletedResponse(id, "inventory_item_link"));
    }
);

export { router };
