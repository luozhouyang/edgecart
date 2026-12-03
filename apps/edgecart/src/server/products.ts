import { readJson } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    CommerceError,
    PRODUCT_STATUSES,
    buildFilterConditions,
    createProductForStore,
    createVariantForStore,
    type CreateProductRequest,
    deletedResponse,
    deleteProductForStore,
    deleteVariantForStore,
    entityResponse,
    getProductById,
    listProductsForStore,
    listResponse,
    parseListParams,
    product as productTable,
    updateProductForStore,
    updateVariantForStore,
    type ProductStatus,
    type UpdateProductRequest,
    type VariantRequest,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readStatusFilter(value: string | undefined): ProductStatus | undefined {
    if (!value) {
        return undefined;
    }
    if (!PRODUCT_STATUSES.includes(value as ProductStatus)) {
        throw new CommerceError(
            "invalid_data",
            `status must be one of: ${PRODUCT_STATUSES.join(", ")}`
        );
    }
    return value as ProductStatus;
}

router.get(
    "/products",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: [
                "created_at",
                "updated_at",
                "title",
                "handle",
                "status",
            ],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listProductsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                status: readStatusFilter(c.req.query("status")),
                handle: c.req.query("handle") || undefined,
                typeId: c.req.query("type_id") || undefined,
                collectionId: c.req.query("collection_id") || undefined,
                externalId: c.req.query("external_id") || undefined,
                extra: buildFilterConditions(
                    new URL(c.req.url).searchParams,
                    {
                        status: { column: productTable.status },
                        handle: { column: productTable.handle },
                        title: { column: productTable.title },
                        external_id: { column: productTable.externalId },
                        created_at: {
                            column: productTable.createdAt,
                            type: "date",
                        },
                        updated_at: {
                            column: productTable.updatedAt,
                            type: "date",
                        },
                    },
                    new Set([
                        "limit",
                        "offset",
                        "order",
                        "q",
                        "fields",
                    ])
                ),
            }
        );

        return c.json(
            listResponse("products", result.products, result.count, params)
        );
    }
);

router.post(
    "/products",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<CreateProductRequest>(c);
        const product = await createProductForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("product", product), 201);
    }
);

router.get(
    "/products/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const product = await getProductById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("product", product));
    }
);

router.post(
    "/products/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<UpdateProductRequest>(c);
        const product = await updateProductForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("product", product));
    }
);

router.delete(
    "/products/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteProductForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "product"));
    }
);

router.post(
    "/products/:id/variants",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<VariantRequest>(c);
        const variant = await createVariantForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("variant", variant), 201);
    }
);

router.post(
    "/products/:id/variants/:variantId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson<VariantRequest>(c);
        const variant = await updateVariantForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("variantId"),
            body
        );
        return c.json(entityResponse("variant", variant));
    }
);

router.delete(
    "/products/:id/variants/:variantId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteVariantForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("variantId")
        );
        return c.json(deletedResponse(id, "variant"));
    }
);

export { router };
