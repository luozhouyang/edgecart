import { parseRequest, readJsonWithSchema } from "@/server/http";
import {
  createMetafieldDefinitionSchema,
  deleteMetafieldDefinitionQuerySchema,
  listMetafieldsQuerySchema,
  metafieldOwnerTypeSchema,
  updateMetafieldDefinitionSchema,
  upsertMetafieldsSchema,
} from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
  createMetafieldDefinitionForStore,
  deletedResponse,
  deleteMetafieldDefinitionForStore,
  deleteMetafieldValueForStore,
  entityResponse,
  listMetafieldDefinitionsForStore,
  listMetafieldsForOwner,
  listResponse,
  parseListParams,
  updateMetafieldDefinitionForStore,
  upsertMetafieldsForOwner,
} from "@edgecart/commerce";
import type { MetafieldOwnerType } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readOwnerTypeFilter(
  value: string | undefined
): MetafieldOwnerType | undefined {
  if (!value) {
    return undefined;
  }
  return parseRequest(metafieldOwnerTypeSchema, value);
}

function readForce(value: string | undefined): boolean {
  if (value === undefined || value === "") {
    return false;
  }
  return parseRequest(deleteMetafieldDefinitionQuerySchema, { force: value })
    .force;
}

router.get(
  "/metafield-definitions",
  requireSession,
  requireStore("header", "viewer"),
  async (c) => {
    const params = parseListParams(c.req.query(), {
      defaultLimit: 20,
      allowedOrder: [
        "created_at",
        "updated_at",
        "name",
        "namespace",
        "key",
      ],
      defaultOrder: { field: "created_at", direction: "desc" },
    });
    const result = await listMetafieldDefinitionsForStore(
      c.get("db"),
      c.get("storeId")!,
      params,
      {
        ownerType: readOwnerTypeFilter(c.req.query("ownerType")),
        namespace: c.req.query("namespace") || undefined,
        key: c.req.query("key") || undefined,
      }
    );
    return c.json(
      listResponse(
        "metafieldDefinitions",
        result.metafieldDefinitions,
        result.count,
        params
      )
    );
  }
);

router.post(
  "/metafield-definitions",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const body = await readJsonWithSchema(
      c,
      createMetafieldDefinitionSchema
    );
    const definition = await createMetafieldDefinitionForStore(
      c.get("db"),
      c.get("storeId")!,
      body
    );
    return c.json(entityResponse("metafieldDefinition", definition), 201);
  }
);

router.post(
  "/metafield-definitions/:id",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const body = await readJsonWithSchema(
      c,
      updateMetafieldDefinitionSchema
    );
    const definition = await updateMetafieldDefinitionForStore(
      c.get("db"),
      c.get("storeId")!,
      c.req.param("id"),
      body
    );
    return c.json(entityResponse("metafieldDefinition", definition));
  }
);

router.delete(
  "/metafield-definitions/:id",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const id = c.req.param("id");
    await deleteMetafieldDefinitionForStore(
      c.get("db"),
      c.get("storeId")!,
      id,
      readForce(c.req.query("force"))
    );
    return c.json(deletedResponse(id, "metafield_definition"));
  }
);

router.get(
  "/metafields",
  requireSession,
  requireStore("header", "viewer"),
  async (c) => {
    const query = parseRequest(listMetafieldsQuerySchema, c.req.query());
    const values = await listMetafieldsForOwner(
      c.get("db"),
      c.get("storeId")!,
      query
    );
    return c.json(entityResponse("metafields", values));
  }
);

router.put(
  "/metafields",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const body = await readJsonWithSchema(c, upsertMetafieldsSchema);
    const values = await upsertMetafieldsForOwner(
      c.get("db"),
      c.get("storeId")!,
      body
    );
    return c.json(entityResponse("metafields", values));
  }
);

router.delete(
  "/metafields/:id",
  requireSession,
  requireStore("header", "admin"),
  async (c) => {
    const id = await deleteMetafieldValueForStore(
      c.get("db"),
      c.get("storeId")!,
      c.req.param("id")
    );
    return c.json(deletedResponse(id, "metafield"));
  }
);

export { router };
