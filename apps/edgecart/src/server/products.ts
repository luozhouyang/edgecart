import { readJsonWithSchema } from "@/server/http";
import { createProductSchema, updateProductSchema, variantCreateSchema, variantUpdateSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { CommerceError, buildFilterConditions, createProductForStore, createVariantForStore, deletedResponse, deleteProductForStore, deleteVariantForStore, entityResponse, getProductById, listProductsForStore, listResponse, parseListParams, product as productTable, restoreProductForStore, updateProductForStore, updateVariantForStore } from "@edgecart/commerce";
import { PRODUCT_STATUSES } from "@edgecart/contract";
import type { CreateProductRequest, ProductStatus, UpdateProductRequest, VariantRequest } from "@edgecart/contract";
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
                typeId: c.req.query("typeId") || undefined,
                collectionId: c.req.query("collectionId") || undefined,
                externalId: c.req.query("externalId") || undefined,
                extra: buildFilterConditions(
                    new URL(c.req.url).searchParams,
                    {
                        status: { column: productTable.status },
                        handle: { column: productTable.handle },
                        title: { column: productTable.title },
                        externalId: { column: productTable.externalId },
                        createdAt: {
                            column: productTable.createdAt,
                            type: "date",
                        },
                        updatedAt: {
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
        const body = await readJsonWithSchema(c, createProductSchema);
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
        const body = await readJsonWithSchema(c, updateProductSchema);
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
    "/products/:id/restore",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const restored = await restoreProductForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("product", restored));
    }
);

router.post(
    "/products/:id/variants",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, variantCreateSchema);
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
        const body = await readJsonWithSchema(c, variantUpdateSchema);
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
