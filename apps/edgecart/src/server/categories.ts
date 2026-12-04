import { readJsonWithSchema } from "@/server/http";
import { createCategorySchema, updateCategorySchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createCategoryForStore, deletedResponse, deleteCategoryForStore, entityResponse, getCategoryById, listCategoriesForStore, listResponse, parseListParams, updateCategoryForStore } from "@edgecart/commerce";
import type { CreateCategoryRequest, UpdateCategoryRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readBoolean(value: string | undefined): boolean | undefined {
    if (value === undefined || value === "") {
        return undefined;
    }
    return value === "true" || value === "1";
}

router.get(
    "/categories",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "name", "handle", "rank"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listCategoriesForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                parentId: c.req.query("parent_category_id") || undefined,
                isActive: readBoolean(c.req.query("is_active")),
                isInternal: readBoolean(c.req.query("is_internal")),
            }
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

router.post(
    "/categories",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createCategorySchema);
        const category = await createCategoryForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("category", category), 201);
    }
);

router.get(
    "/categories/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const category = await getCategoryById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("category", category));
    }
);

router.post(
    "/categories/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateCategorySchema);
        const category = await updateCategoryForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("category", category));
    }
);

router.delete(
    "/categories/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteCategoryForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "category"));
    }
);

export { router };
