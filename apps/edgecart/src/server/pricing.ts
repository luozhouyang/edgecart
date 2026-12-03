import { readJson } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    CommerceError,
    PRICE_LIST_STATUSES,
    PRICE_LIST_TYPES,
    addPriceForVariant,
    createPriceListForStore,
    type CreatePriceListRequest,
    type CreatePriceRequest,
    deletedResponse,
    deletePriceForStore,
    deletePriceListForStore,
    entityResponse,
    getPriceListById,
    listPriceListsForStore,
    listPricesForStore,
    listResponse,
    parseListParams,
    updatePriceForStore,
    updatePriceListForStore,
    type PriceListStatus,
    type PriceListType,
    type UpdatePriceListRequest,
    type UpdatePriceRequest,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readPriceListStatus(
    value: string | undefined
): PriceListStatus | undefined {
    if (!value) {
        return undefined;
    }
    if (!PRICE_LIST_STATUSES.includes(value as PriceListStatus)) {
        throw new CommerceError(
            "invalid_data",
            `status must be one of: ${PRICE_LIST_STATUSES.join(", ")}`
        );
    }
    return value as PriceListStatus;
}

function readPriceListType(
    value: string | undefined
): PriceListType | undefined {
    if (!value) {
        return undefined;
    }
    if (!PRICE_LIST_TYPES.includes(value as PriceListType)) {
        throw new CommerceError(
            "invalid_data",
            `type must be one of: ${PRICE_LIST_TYPES.join(", ")}`
        );
    }
    return value as PriceListType;
}

router.get(
    "/price-lists",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "title"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listPriceListsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                status: readPriceListStatus(c.req.query("status")),
                type: readPriceListType(c.req.query("type")),
            }
        );

        return c.json(
            listResponse(
                "price_lists",
                result.priceLists,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/price-lists",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<CreatePriceListRequest>(c);
        const priceList = await createPriceListForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("price_list", priceList), 201);
    }
);

router.get(
    "/price-lists/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const priceList = await getPriceListById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("price_list", priceList));
    }
);

router.post(
    "/price-lists/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<UpdatePriceListRequest>(c);
        const priceList = await updatePriceListForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("price_list", priceList));
    }
);

router.delete(
    "/price-lists/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deletePriceListForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "price_list"));
    }
);

router.get(
    "/prices",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "amount"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listPricesForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                priceListId: c.req.query("price_list_id") || undefined,
                priceSetId: c.req.query("price_set_id") || undefined,
                currencyCode: c.req.query("currency_code") || undefined,
            }
        );

        return c.json(
            listResponse("prices", result.prices, result.count, params)
        );
    }
);

router.post(
    "/products/:id/variants/:variantId/prices",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<CreatePriceRequest>(c);
        const price = await addPriceForVariant(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("variantId"),
            body
        );
        return c.json(entityResponse("price", price), 201);
    }
);

router.post(
    "/prices/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<UpdatePriceRequest>(c);
        const price = await updatePriceForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("price", price));
    }
);

router.delete(
    "/prices/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deletePriceForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "price"));
    }
);

export { router };
