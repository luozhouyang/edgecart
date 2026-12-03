import { readJson } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    createInventoryItemForStore,
    createReservationForStore,
    createStockLocationForStore,
    type CreateInventoryItemRequest,
    type CreateReservationRequest,
    type CreateStockLocationRequest,
    deletedResponse,
    deleteInventoryItemForStore,
    deleteReservationForStore,
    deleteStockLocationForStore,
    entityResponse,
    getInventoryItemById,
    getReservationById,
    getStockLocationById,
    type InventoryLevelRequest,
    linkVariantInventoryItem,
    listInventoryItemsForStore,
    listReservationsForStore,
    listResponse,
    listStockLocationsForStore,
    parseListParams,
    setInventoryLevelForItem,
    unlinkVariantInventoryItem,
    type UpdateInventoryItemRequest,
    type UpdateStockLocationRequest,
    updateInventoryItemForStore,
    updateStockLocationForStore,
    type VariantInventoryLinkRequest,
} from "@edgecart/commerce";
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
                "stock_locations",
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
        const body = await readJson<CreateStockLocationRequest>(c);
        const location = await createStockLocationForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("stock_location", location), 201);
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
        return c.json(entityResponse("stock_location", location));
    }
);

router.post(
    "/stock-locations/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<UpdateStockLocationRequest>(c);
        const location = await updateStockLocationForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("stock_location", location));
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
            { locationId: c.req.query("location_id") || undefined }
        );

        return c.json(
            listResponse(
                "inventory_items",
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
        const body = await readJson<CreateInventoryItemRequest>(c);
        const item = await createInventoryItemForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("inventory_item", item), 201);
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
        return c.json(entityResponse("inventory_item", item));
    }
);

router.post(
    "/inventory-items/:id/location-levels",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<InventoryLevelRequest>(c);
        const level = await setInventoryLevelForItem(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("inventory_level", level));
    }
);

router.post(
    "/inventory-items/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<UpdateInventoryItemRequest>(c);
        const item = await updateInventoryItemForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("inventory_item", item));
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
                    c.req.query("inventory_item_id") || undefined,
                locationId: c.req.query("location_id") || undefined,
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
        const body = await readJson<CreateReservationRequest>(c);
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
        const body = await readJson<VariantInventoryLinkRequest>(c);
        const link = await linkVariantInventoryItem(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("variantId"),
            body
        );
        return c.json(entityResponse("inventory_item_link", link), 201);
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
