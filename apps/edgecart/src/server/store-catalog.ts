import { resolveCustomer } from "@/server/middlewares/customer";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    CommerceError,
    entityResponse,
    getStoreById,
    getStorefrontProduct,
    listResponse,
    listStorefrontCategories,
    listStorefrontCollections,
    listStorefrontProducts,
    listStorefrontRegions,
    parseListParams,
    resolveStorefrontContext,
} from "@edgecart/commerce";
import { Hono, type Context } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readQuantity(value: string | undefined): number | undefined {
    if (value === undefined || value === "") {
        return undefined;
    }
    const quantity = Number(value);
    if (!Number.isInteger(quantity) || quantity < 1) {
        throw new CommerceError(
            "invalid_data",
            "quantity must be an integer >= 1"
        );
    }
    return quantity;
}

function readLocale(c: Context<HonoRuntimeContext>): string | undefined {
    const header = c.req.header("x-medusa-locale")?.trim();
    const query = c.req.query("locale")?.trim();
    return header || query || undefined;
}

router.get(
    "/store/products",
    requirePublishableKey,
    resolveCustomer,
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "title", "handle"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });
        const context = await resolveStorefrontContext(
            c.get("db"),
            c.get("storeId")!,
            {
                regionId: c.req.query("regionId") || undefined,
                currencyCode: c.req.query("currencyCode") || undefined,
                quantity: readQuantity(c.req.query("quantity")),
                customerId: c.get("customerId"),
                salesChannelIds: c.get("salesChannelIds") ?? [],
            }
        );

        const result = await listStorefrontProducts(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                handle: c.req.query("handle") || undefined,
                typeId: c.req.query("typeId") || undefined,
                collectionId: c.req.query("collectionId") || undefined,
                categoryId: c.req.query("categoryId") || undefined,
            },
            context,
            readLocale(c)
        );

        return c.json(
            listResponse("products", result.products, result.count, params)
        );
    }
);

router.get(
    "/store/products/:id",
    requirePublishableKey,
    resolveCustomer,
    async (c) => {
        const context = await resolveStorefrontContext(
            c.get("db"),
            c.get("storeId")!,
            {
                regionId: c.req.query("regionId") || undefined,
                currencyCode: c.req.query("currencyCode") || undefined,
                quantity: readQuantity(c.req.query("quantity")),
                customerId: c.get("customerId"),
                salesChannelIds: c.get("salesChannelIds") ?? [],
            }
        );

        const product = await getStorefrontProduct(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            context,
            readLocale(c)
        );

        return c.json(entityResponse("product", product));
    }
);

router.get(
    "/store/categories",
    requirePublishableKey,
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "name", "rank"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listStorefrontCategories(
            c.get("db"),
            c.get("storeId")!,
            params,
            c.get("salesChannelIds") ?? [],
            readLocale(c)
        );

        return c.json(
            listResponse(
                "categories",
                result.categories,
                result.count,
                params
            )
        );
    }
);

router.get(
    "/store/collections",
    requirePublishableKey,
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "title"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listStorefrontCollections(
            c.get("db"),
            c.get("storeId")!,
            params,
            c.get("salesChannelIds") ?? [],
            readLocale(c)
        );

        return c.json(
            listResponse(
                "collections",
                result.collections,
                result.count,
                params
            )
        );
    }
);

/**
 * Storefront bootstrap: the store profile plus its default region, so the
 * storefront can render branding and default pricing without extra calls.
 */
router.get("/store/storefront", requirePublishableKey, async (c) => {
    const record = await getStoreById(c.get("db"), c.get("storeId")!);
    const regions = await listStorefrontRegions(c.get("db"), c.get("storeId")!, {
        limit: 100,
        offset: 0,
    });
    const defaultRegion =
        regions.regions.find(
            (region) => region.id === record.defaultRegionId
        ) ?? null;
    return c.json({
        store: {
            id: record.id,
            name: record.name,
            handle: record.handle,
            description: record.description,
            logoUrl: record.logoUrl,
            defaultRegionId: record.defaultRegionId,
            supportedCurrencies: record.supportedCurrencies,
            supportedLocales: record.supportedLocales,
        },
        defaultRegion: defaultRegion,
    });
});

router.get("/store/regions", requirePublishableKey, async (c) => {
    const params = parseListParams(c.req.query(), {
        defaultLimit: 20,
        allowedOrder: ["created_at", "updated_at", "name"],
        defaultOrder: { field: "created_at", direction: "asc" },
    });

    const result = await listStorefrontRegions(
        c.get("db"),
        c.get("storeId")!,
        params
    );

    return c.json(
        listResponse("regions", result.regions, result.count, params)
    );
});

export { router };
