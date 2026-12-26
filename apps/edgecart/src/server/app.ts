import {
    CommerceError,
    commerceErrorLike,
    constraintError,
    errorBody,
} from "@edgecart/commerce";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { trustedOrigins } from "@/lib/trusted-origins";
import { fieldSelection } from "@/server/middlewares/fields";
import { idempotentAdminMutations } from "@/server/middlewares/idempotency";
import {
    auditMutations,
    requestObservability,
} from "@/server/middlewares/observability";
import { rateLimit } from "@/server/middlewares/ratelimit";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { router as apiKeyRouter } from "./api-keys";
import { router as authRouter } from "./auth";
import { router as cartRouter } from "./carts";
import { router as categoryRouter } from "./categories";
import { router as collectionRouter } from "./collections";
import { router as currencyRouter } from "./currencies";
import { router as customerRouter } from "./customers";
import { router as customerGroupRouter } from "./customer-groups";
import { router as customerSegmentRouter } from "./customer-segments";
import { router as dashboardRouter } from "./dashboard";
import { router as fulfillmentRouter } from "./fulfillments";
import { router as giftCardRouter } from "./gift-cards";
import { router as inventoryRouter } from "./inventory";
import { router as marketplaceRouter } from "./marketplace";
import { router as commerceRulesRouter } from "./commerce-rules";
import { router as metafieldRouter } from "./metafields";
import { router as observabilityRouter } from "./observability";
import { router as orderChangeRouter } from "./order-changes";
import { router as orderDraftRouter } from "./order-drafts";
import { router as orderEditRouter } from "./order-edits";
import { router as orderRouter } from "./orders";
import { router as paymentRouter } from "./payments";
import { router as pluginRegistryRouter } from "./plugin-registry";
import { router as pluginAdminRouter } from "./plugin-admin";
import { router as pluginRouter } from "./plugins";
import { router as pricingRouter } from "./pricing";
import { router as promotionRouter } from "./promotions";
import { router as productRouter } from "./products";
import { router as regionRouter } from "./regions";
import { router as salesChannelRouter } from "./sales-channels";
import { router as searchAdminRouter } from "./search-admin";
import { router as storeCatalogRouter } from "./store-catalog";
import { router as storefrontPluginsRouter } from "./storefront-plugins";
import { router as storefrontConfigRouter } from "./storefront-config";
import { router as storefrontThemeRouter } from "./storefront-theme";
import { router as storeRouter } from "./stores";
import { router as storeLocaleRouter } from "./store-locales";
import { router as storeCustomerRouter } from "./store-customer";
import { router as taxRouter } from "./tax";
import { router as themeRouter } from "./themes";
import { router as translationRouter } from "./translations";
import { router as uploadRouter } from "./uploads";
import { router as webhookRouter } from "./webhooks";

const app = new Hono<HonoRuntimeContext>().basePath("/api");

app.use(
    "*",
    cors({
        // Self-hosted deployments set TRUSTED_ORIGINS; unknown origins get no
        // CORS headers, so a browser cannot read credentialed responses.
        origin: (origin) => (trustedOrigins().includes(origin) ? origin : null),
        allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowHeaders: [
            "Content-Type",
            "Authorization",
            "x-store-id",
            "x-publishable-api-key",
            "x-medusa-locale",
            "Idempotency-Key",
        ],
        credentials: true,
    })
);

app.use("*", requestObservability);
// Cookie-authenticated mutations must not be submittable by another origin.
// Browsers send Origin for cross-site form/fetch submissions; API clients
// without cookies (publishable keys, bearer tokens) are unaffected, and
// non-browser callers can omit Origin. A missing Origin is not proof of a
// browser request, so it stays allowed for CLI compatibility.
app.use("*", async (c, next) => {
    const method = c.req.method;
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
        return next();
    }
    if (!c.req.header("cookie")) {
        return next();
    }
    const origin = c.req.header("origin");
    if (!origin) {
        return next();
    }
    let parsed: URL;
    try {
        parsed = new URL(origin);
    } catch {
        throw new CommerceError(
            "not_allowed",
            "Cross-origin mutation is not allowed",
            "csrf_origin_rejected"
        );
    }
    const requestHost = c.req.header("host");
    if (
        trustedOrigins().includes(parsed.origin) ||
        (requestHost !== undefined && parsed.host === requestHost)
    ) {
        return next();
    }
    throw new CommerceError(
        "not_allowed",
        "Cross-origin mutation is not allowed",
        "csrf_origin_rejected"
    );
});
app.use("*", auditMutations);
app.use("*", idempotentAdminMutations);
app.use("/store/*", rateLimit("basic"));
app.use("/marketplace/*", rateLimit("basic"));
app.use("/marketplace/connect/start", rateLimit("strict"));
app.use("/marketplace/installs", rateLimit("strict"));
// Key-free bootstrap: rate-limit it too, since it can provision a key.
app.use("/storefront-config", rateLimit("basic"));
app.use("*", fieldSelection);

app.route("/", authRouter);
app.route("/", storeRouter);
app.route("/", storeLocaleRouter);
app.route("/", regionRouter);
app.route("/", currencyRouter);
app.route("/", productRouter);
app.route("/", categoryRouter);
app.route("/", collectionRouter);
app.route("/", pricingRouter);
app.route("/", inventoryRouter);
app.route("/", commerceRulesRouter);
app.route("/", metafieldRouter);
app.route("/", fulfillmentRouter);
app.route("/", taxRouter);
app.route("/", promotionRouter);
app.route("/", translationRouter);
app.route("/", uploadRouter);
app.route("/", customerRouter);
app.route("/", customerGroupRouter);
app.route("/", customerSegmentRouter);
app.route("/", dashboardRouter);
app.route("/", salesChannelRouter);
app.route("/", apiKeyRouter);
app.route("/", cartRouter);
// Registered before the orders router: `/orders/drafts` must not fall through
// to the `/orders/:id` read.
app.route("/", orderDraftRouter);
// Registered before the orders router for the same reason: the edit routes
// live under `/orders/:id/edits` and `/order-edits`.
app.route("/", orderEditRouter);
app.route("/", orderRouter);
app.route("/", orderChangeRouter);
app.route("/", observabilityRouter);
app.route("/", webhookRouter);
app.route("/", giftCardRouter);
app.route("/", paymentRouter);
app.route("/", pluginRegistryRouter);
app.route("/", pluginRouter);
app.route("/", pluginAdminRouter);
app.route("/", marketplaceRouter);
app.route("/", searchAdminRouter);
app.route("/", storeCatalogRouter);
app.route("/", storeCustomerRouter);
app.route("/", storefrontPluginsRouter);
app.route("/", storefrontConfigRouter);
app.route("/", storefrontThemeRouter);
app.route("/", themeRouter);

app.notFound((c) => c.json(errorBody("not_found", "Not Found"), 404));

app.onError((error, c) => {
    // Kernel RPC errors cross a service binding and lose their prototype;
    // normalize both local instances and reconstructed errors.
    const commerceError = commerceErrorLike(error);
    if (commerceError) {
        return c.json(
            errorBody(
                commerceError.type,
                commerceError.message,
                commerceError.code
            ),
            commerceError.status as 400
        );
    }

    const mapped = constraintError(error);
    if (mapped) {
        return c.json(
            errorBody(mapped.type, mapped.message, mapped.code),
            mapped.status as 400
        );
    }

    console.error(error);
    return c.json(errorBody("unknown_error", "Internal Server Error"), 500);
});

export default app;
