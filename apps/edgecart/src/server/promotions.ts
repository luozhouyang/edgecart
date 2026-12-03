import { readJson } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    CommerceError,
    PROMOTION_STATUSES,
    createCampaignForStore,
    createPromotionForStore,
    createPromotionRuleForStore,
    deletedResponse,
    deleteCampaignForStore,
    deletePromotionForStore,
    deletePromotionRuleForStore,
    entityResponse,
    getCampaignForStore,
    getPromotionForStore,
    listCampaignsForStore,
    listPromotionsForStore,
    type AddPromotionToCartRequest,
    type ApplicationMethodRequest,
    type CampaignBudgetRequest,
    type CreateCampaignRequest,
    type CreatePromotionRequest,
    type PromotionRuleRequest,
    type PromotionStatus,
    type UpdatePromotionRequest,
    updatePromotionForStore,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readStatus(value: string | undefined): PromotionStatus | undefined {
    if (!value) {
        return undefined;
    }
    if (!PROMOTION_STATUSES.includes(value as PromotionStatus)) {
        throw new CommerceError(
            "invalid_data",
            `status must be one of: ${PROMOTION_STATUSES.join(", ")}`
        );
    }
    return value as PromotionStatus;
}

router.get(
    "/campaigns",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const campaigns = await listCampaignsForStore(
            c.get("db"),
            c.get("storeId")!
        );
        return c.json({ campaigns });
    }
);

router.post(
    "/campaigns",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const campaign = await createCampaignForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJson<CreateCampaignRequest>(c)
        );
        return c.json(entityResponse("campaign", campaign), 201);
    }
);

router.get(
    "/campaigns/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const campaign = await getCampaignForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("campaign", campaign));
    }
);

router.delete(
    "/campaigns/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deleteCampaignForStore(c.get("db"), c.get("storeId")!, id);
        return c.json(deletedResponse(id, "campaign"));
    }
);

router.get(
    "/promotions",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const promotions = await listPromotionsForStore(
            c.get("db"),
            c.get("storeId")!,
            {
                status: readStatus(c.req.query("status")),
                campaignId: c.req.query("campaign_id") || undefined,
            }
        );
        return c.json({ promotions });
    }
);

router.post(
    "/promotions",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const promotion = await createPromotionForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJson<CreatePromotionRequest>(c)
        );
        return c.json(entityResponse("promotion", promotion), 201);
    }
);

router.get(
    "/promotions/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const promotion = await getPromotionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("promotion", promotion));
    }
);

router.post(
    "/promotions/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const promotion = await updatePromotionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJson<UpdatePromotionRequest>(c)
        );
        return c.json(entityResponse("promotion", promotion));
    }
);

router.delete(
    "/promotions/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deletePromotionForStore(c.get("db"), c.get("storeId")!, id);
        return c.json(deletedResponse(id, "promotion"));
    }
);

router.post(
    "/promotions/:id/rules",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const rule = await createPromotionRuleForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJson<PromotionRuleRequest>(c)
        );
        return c.json(entityResponse("promotion_rule", rule), 201);
    }
);

router.delete(
    "/promotion-rules/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deletePromotionRuleForStore(c.get("db"), c.get("storeId")!, id);
        return c.json(deletedResponse(id, "promotion_rule"));
    }
);

export { router };
