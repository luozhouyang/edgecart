import { Hono } from "hono";
import { CommerceError } from "@edgecart/commerce";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import { readJsonLimited } from "@/server/http";
import {
  cancelMarketplaceConnection,
  disconnectMarketplaceConnection,
  getMarketplaceConnectionDTO,
  pollMarketplaceConnection,
  startMarketplaceConnection,
  updateMarketplaceConnectionSettings,
} from "./marketplace/connection";
import {
  getMarketplaceCatalog,
  getMarketplacePlugin,
  parseMarketplaceCatalogQuery,
} from "./marketplace/catalog";
import {
  applyMarketplaceUpdate,
  checkMarketplaceUpdates,
  dismissMarketplaceUpdate,
  installMarketplaceRelease,
  listMarketplaceUpdates,
} from "./marketplace/installs";
import { syncMarketplaceRevocations } from "./marketplace/revocations";
import { marketplaceConnectionClient } from "./marketplace/connection";
import { marketplaceConfig } from "./marketplace/config";
import { marketplaceError } from "./marketplace/errors";
import { resetMarketplaceOrigin } from "./marketplace/reset";

const router = new Hono<HonoRuntimeContext>();

router.use("/marketplace/*", requireSession);
router.use("/marketplace/*", requireStore("header", "admin"));

interface InstallRequest {
  marketplaceReleaseId?: string;
  trustHash?: string;
  grantedCapabilities?: string[];
}

interface UpdateRequest {
  trustHash?: string;
  grantedCapabilities?: string[];
}

interface ConnectionPatchRequest {
  telemetryEnabled?: boolean;
  syncIntervalMinutes?: number;
}

interface ResetRequest {
  confirm?: string;
}

function requiredString(value: string | undefined, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new CommerceError("invalid_data", `${field} is required`);
  }
  return value.trim();
}

function stringArray(value: string[] | undefined, field: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new CommerceError("invalid_data", `${field} must be a string array`);
  }
  return [...new Set(value)];
}

router.get("/marketplace/connection", async (c) => {
  const connection = await getMarketplaceConnectionDTO(
    c.get("db"),
    c.get("storeId")!,
    marketplaceConfig(c.env).origin
  );
  return c.json({ marketplaceConnection: connection });
});

router.post("/marketplace/reset", async (c) => {
  const body = await readJsonLimited<ResetRequest>(c);
  const result = await resetMarketplaceOrigin({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
    confirm: typeof body.confirm === "string" ? body.confirm : "",
  });
  return c.json({ marketplaceReset: result });
});

router.post("/marketplace/connect/start", async (c) => {
  const attempt = await startMarketplaceConnection({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
    actorId: c.get("session")?.user.id,
  });
  return c.json({ marketplaceConnectAttempt: attempt }, 201);
});

router.post("/marketplace/connect/poll", async (c) => {
  const result = await pollMarketplaceConnection({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
  });
  return c.json({ marketplaceConnect: result });
});

router.post("/marketplace/connect/cancel", async (c) => {
  await cancelMarketplaceConnection(c.get("db"), c.get("storeId")!);
  return c.json({ ok: true });
});

router.post("/marketplace/disconnect", async (c) => {
  await disconnectMarketplaceConnection({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
  });
  return c.json({ ok: true });
});

router.patch("/marketplace/connection", async (c) => {
  const body = await readJsonLimited<ConnectionPatchRequest>(c);
  if (
    body.telemetryEnabled !== undefined &&
    typeof body.telemetryEnabled !== "boolean"
  ) {
    throw new CommerceError("invalid_data", "telemetryEnabled must be a boolean");
  }
  if (
    body.syncIntervalMinutes !== undefined &&
    (!Number.isInteger(body.syncIntervalMinutes) ||
      body.syncIntervalMinutes < 5 ||
      body.syncIntervalMinutes > 60)
  ) {
    throw new CommerceError(
      "invalid_data",
      "syncIntervalMinutes must be between 5 and 60"
    );
  }
  const connection = await updateMarketplaceConnectionSettings({
    db: c.get("db"),
    storeId: c.get("storeId")!,
    telemetryEnabled: body.telemetryEnabled,
    syncIntervalMinutes: body.syncIntervalMinutes,
  });
  return c.json({ marketplaceConnection: connection });
});

router.get("/marketplace/catalog", async (c) => {
  const page = await getMarketplaceCatalog({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
    query: parseMarketplaceCatalogQuery(new URL(c.req.url)),
  });
  return c.json(page);
});

router.get("/marketplace/plugins/:pluginId", async (c) => {
  const plugin = await getMarketplacePlugin({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
    pluginId: c.req.param("pluginId"),
  });
  return c.json({ marketplacePlugin: plugin });
});

router.get("/marketplace/releases/:remoteId", async (c) => {
  try {
    const { client } = await marketplaceConnectionClient({
      db: c.get("db"),
      env: c.env,
      storeId: c.get("storeId")!,
    });
    const config = marketplaceConfig(c.env);
    const preflight = await client.getReleasePreflight(
      c.req.param("remoteId"),
      {
        compat: config.edgecartVersion,
        edgecartVersion: config.edgecartVersion,
      }
    );
    return c.json({ marketplaceRelease: preflight });
  } catch (error) {
    throw marketplaceError(error);
  }
});

router.post("/marketplace/installs", async (c) => {
  const body = await readJsonLimited<InstallRequest>(c);
  const result = await installMarketplaceRelease({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
    remoteReleaseId: requiredString(body.marketplaceReleaseId, "marketplaceReleaseId"),
    trustHash: requiredString(body.trustHash, "trustHash"),
    grantedCapabilities: stringArray(
      body.grantedCapabilities,
      "grantedCapabilities"
    ),
    actorId: c.get("session")?.user.id,
  });
  return c.json(result, 201);
});

router.get("/marketplace/updates", async (c) => {
  const updates = await listMarketplaceUpdates(c.get("db"), c.get("storeId")!);
  return c.json({ marketplaceUpdates: updates });
});

router.post("/marketplace/updates/check", async (c) => {
  const updates = await checkMarketplaceUpdates({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
  });
  return c.json({ marketplaceUpdates: updates });
});

router.post("/marketplace/updates/:pluginId/apply", async (c) => {
  const body = await readJsonLimited<UpdateRequest>(c);
  const installation = await applyMarketplaceUpdate({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
    pluginId: c.req.param("pluginId"),
    trustHash: requiredString(body.trustHash, "trustHash"),
    grantedCapabilities: stringArray(
      body.grantedCapabilities,
      "grantedCapabilities"
    ),
    actorId: c.get("session")?.user.id,
  });
  return c.json({ pluginInstallation: installation });
});

router.post("/marketplace/updates/:pluginId/dismiss", async (c) => {
  await dismissMarketplaceUpdate({
    db: c.get("db"),
    storeId: c.get("storeId")!,
    pluginId: c.req.param("pluginId"),
  });
  return c.json({ ok: true });
});

router.post("/marketplace/revocations/check", async (c) => {
  const result = await syncMarketplaceRevocations({
    db: c.get("db"),
    env: c.env,
    storeId: c.get("storeId")!,
  });
  return c.json({ marketplaceRevocations: result });
});

export { router };
