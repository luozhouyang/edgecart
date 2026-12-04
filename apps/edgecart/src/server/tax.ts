import { readJsonWithSchema } from "@/server/http";
import { createTaxRateRuleSchema, createTaxRateSchema, createTaxRegionSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createTaxRateForStore, createTaxRateRuleForStore, createTaxRegionForStore, deletedResponse, deleteTaxRateForStore, deleteTaxRateRuleForStore, deleteTaxRegionForStore, entityResponse, getTaxRateForStore, getTaxRegionForStore, listTaxRateRulesForStore, listTaxRatesForStore, listTaxRegionsForStore } from "@edgecart/commerce";
import type { CreateTaxRateRequest, CreateTaxRateRuleRequest, CreateTaxRegionRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/tax-regions",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const regions = await listTaxRegionsForStore(
            c.get("db"),
            c.get("storeId")!,
            { countryCode: c.req.query("country_code") || undefined }
        );
        return c.json({ tax_regions: regions });
    }
);

router.post(
    "/tax-regions",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const region = await createTaxRegionForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, createTaxRegionSchema),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("tax_region", region), 201);
    }
);

router.get(
    "/tax-regions/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const region = await getTaxRegionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("tax_region", region));
    }
);

router.delete(
    "/tax-regions/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deleteTaxRegionForStore(c.get("db"), c.get("storeId")!, id);
        return c.json(deletedResponse(id, "tax_region"));
    }
);

router.get(
    "/tax-rates",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const rates = await listTaxRatesForStore(
            c.get("db"),
            c.get("storeId")!,
            { taxRegionId: c.req.query("tax_region_id") || undefined }
        );
        return c.json({ tax_rates: rates });
    }
);

router.post(
    "/tax-rates",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const rate = await createTaxRateForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, createTaxRateSchema),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("tax_rate", rate), 201);
    }
);

router.get(
    "/tax-rates/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const rate = await getTaxRateForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("tax_rate", rate));
    }
);

router.delete(
    "/tax-rates/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deleteTaxRateForStore(c.get("db"), c.get("storeId")!, id);
        return c.json(deletedResponse(id, "tax_rate"));
    }
);

router.get(
    "/tax-rate-rules",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const rules = await listTaxRateRulesForStore(
            c.get("db"),
            c.get("storeId")!,
            { taxRateId: c.req.query("tax_rate_id") || undefined }
        );
        return c.json({ tax_rate_rules: rules });
    }
);

router.post(
    "/tax-rate-rules",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const rule = await createTaxRateRuleForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, createTaxRateRuleSchema),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("tax_rate_rule", rule), 201);
    }
);

router.delete(
    "/tax-rate-rules/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deleteTaxRateRuleForStore(c.get("db"), c.get("storeId")!, id);
        return c.json(deletedResponse(id, "tax_rate_rule"));
    }
);

export { router };
