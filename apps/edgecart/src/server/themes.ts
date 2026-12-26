import { baselineRegistry } from "@/components/storefront/theme/registry";
import { baselineTheme } from "@/lib/theme/baseline-manifest";
import {
    themeBucket,
    themeCache,
    themePreviewSecret,
} from "@/server/bindings";
import { readBytesLimited, readJsonLimited } from "@/server/http";
import { rateLimit } from "@/server/middlewares/ratelimit";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    assertStoreMembership,
    CommerceError,
    errorBody,
    getStoreById,
} from "@edgecart/commerce";
import { PLUGIN_STOREFRONT_SLOTS } from "@edgecart/plugin-blocks";
import {
  readThemeZip,
  validateThemePackage,
  type ThemeValidationReport,
} from "@edgecart/theme-package";
import {
  ThemeError,
  acceptThemeConsent,
  activateTheme,
  createThemePreviewToken,
  createThemeRelease,
  deactivateTheme,
  discardThemeDraft,
  getStoreTheme,
  installTheme,
  listThemeInstallations,
  listThemeReleases,
  publishThemeTemplates,
  requireInstallation,
  rollbackTheme,
  serveThemeAsset,
  uninstallTheme,
  updateThemeSettings,
  upgradeTheme,
} from "@edgecart/theme-runtime";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

const MAX_THEME_PACKAGE_BYTES = 10 * 1024 * 1024;
const PREVIEW_TTL_MS = 15 * 60 * 1000;

function storefrontBaseUrl(
    env: Env | undefined,
    domain: string | null | undefined
): string {
    const configured = env?.STOREFRONT_URL?.trim();
    if (configured) return configured.replace(/\/+$/, "");
    const normalized = domain
        ?.trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "");
    return normalized ? `https://${normalized}` : "";
}

const KNOWN_SECTION_TYPES = Object.keys(baselineRegistry);
/** The theme slot contract must match the plugin storefront contract. */
const KNOWN_SLOTS = [...PLUGIN_STOREFRONT_SLOTS];

interface ThemeErrorLike {
    code: string;
    message: string;
}

function themeErrorLike(error: unknown): ThemeErrorLike | null {
    if (error instanceof ThemeError) {
        return error;
    }
    if (typeof error !== "object" || error === null) {
        return null;
    }
    const candidate = error as {
        name?: unknown;
        code?: unknown;
        message?: unknown;
    };
    if (candidate.name !== "ThemeError" || typeof candidate.code !== "string") {
        return null;
    }
    return {
        code: candidate.code,
        message:
            typeof candidate.message === "string"
                ? candidate.message
                : "Theme error",
    };
}

function themeCommerceError(error: ThemeErrorLike): CommerceError {
    switch (error.code) {
        case "theme_not_found":
        case "release_not_found":
            return new CommerceError("not_found", error.message, error.code);
        case "theme_not_installed":
        case "theme_conflict":
        case "theme_release_conflict":
        case "theme_consent_required":
        case "release_yanked":
            return new CommerceError("conflict", error.message, error.code);
        case "theme_runtime_unsupported":
        case "theme_incompatible":
        case "theme_invalid_settings":
        case "theme_invalid_template":
        case "theme_invalid_package":
            return new CommerceError("invalid_data", error.message, error.code);
        default:
            return new CommerceError(
                "unexpected_state",
                error.message,
                error.code
            );
    }
}

/**
 * Maps lifecycle `ThemeError`s onto the shared HTTP error envelope. This router
 * error handler also applies when the router is mounted into the app, where the
 * parent Hono error handler would otherwise turn unknown errors into a 500.
 * Other errors are rethrown so the app-level handler can normalize them.
 */
router.onError((error, c) => {
    const themeError = themeErrorLike(error);
    if (themeError) {
        const mapped = themeCommerceError(themeError);
        return c.json(
            errorBody(mapped.type, mapped.message, mapped.code),
            mapped.status as 400
        );
    }
    throw error;
});

function objectField(value: unknown, name: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new CommerceError("invalid_data", `${name} must be an object`);
    }
    return value as Record<string, unknown>;
}

function zipErrorReport(error: unknown): ThemeValidationReport {
    return {
        ok: false,
        issues: [
            {
                severity: "error",
                code: "ZIP_INVALID",
                path: "theme.zip",
                message:
                    error instanceof Error ? error.message : String(error),
            },
        ],
        summary: { files: 0, bytes: 0, templates: 0, sections: 0, assets: 0 },
    };
}

function builtinSummary(): {
    id: string;
    name: string;
    version: string;
} {
    return {
        id: baselineTheme.id,
        name: baselineTheme.name,
        version: baselineTheme.version,
    };
}

router.get(
    "/themes",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const db = c.get("db");
        const storeId = c.get("storeId")!;
        const [releases, installations, active] = await Promise.all([
            listThemeReleases(db, storeId),
            listThemeInstallations(db, storeId),
            getStoreTheme(db, storeId),
        ]);
        return c.json({
            builtin: builtinSummary(),
            releases,
            installations,
            activeInstallationId: active?.installationId ?? null,
        });
    }
);

/**
 * Serves release assets to signed-in store members, including releases that
 * are uploaded but not yet installed (the admin shows their preview image).
 * `<img>` requests cannot set `x-store-id`, so the store travels in `storeId`;
 * membership is verified before any bytes are read.
 */
router.get(
    "/themes/:releaseId/assets/:*{.*}",
    requireSession,
    async (c) => {
        const queryStoreId = c.req.query("storeId")?.trim();
        const storeId = queryStoreId || c.req.header("x-store-id")?.trim();
        if (!storeId) {
            throw new CommerceError(
                "invalid_data",
                "storeId is required"
            );
        }
        const db = c.get("db");
        const session = c.get("session")!;
        await assertStoreMembership(db, session.user.id, storeId, "viewer");

        const bucket = themeBucket(c.env);
        if (!bucket) {
            throw new CommerceError(
                "not_allowed",
                "Theme storage is not configured",
                "themes_unavailable"
            );
        }

        const asset = await serveThemeAsset(db, bucket, {
            storeId,
            releaseId: c.req.param("releaseId"),
            path: c.req.param("*") ?? "",
        });
        if (!asset) {
            throw new CommerceError("not_found", "Asset not found");
        }

        const body = new ArrayBuffer(asset.bytes.byteLength);
        new Uint8Array(body).set(asset.bytes);

        return new Response(body, {
            headers: {
                "Content-Type": asset.contentType,
                "Cache-Control": "private, max-age=300",
                ETag: asset.etag,
                "X-Content-Type-Options": "nosniff",
            },
        });
    }
);

router.post(
    "/themes/upload",
    requireSession,
    requireStore("header", "admin"),
    rateLimit("strict"),
    async (c) => {
        const bucket = themeBucket(c.env);
        if (!bucket) {
            throw new CommerceError(
                "not_allowed",
                "Theme storage is not configured",
                "themes_unavailable"
            );
        }

        const bytes = await readBytesLimited(c, MAX_THEME_PACKAGE_BYTES);
        try {
            const files = await readThemeZip(bytes);
            const report = await validateThemePackage(files, {
                knownSectionTypes: KNOWN_SECTION_TYPES,
                knownSlots: KNOWN_SLOTS,
            });
            if (!report.ok) {
                return c.json({ report }, 422);
            }
            const release = await createThemeRelease(
                c.get("db"),
                bucket,
                {
                    storeId: c.get("storeId")!,
                    files,
                    bundle: bytes,
                    report,
                }
            );
            return c.json({ release, report }, 201);
        } catch (error) {
            if (themeErrorLike(error)) {
                throw error;
            }
            const message =
                error instanceof Error ? error.message : String(error);
            if (/UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(message)) {
                return c.json(
                    errorBody(
                        "duplicate_error",
                        "This theme version has already been uploaded"
                    ),
                    409
                );
            }
            return c.json({ report: zipErrorReport(error) }, 422);
        }
    }
);

router.post(
    "/themes/:releaseId/install",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const installation = await installTheme(c.get("db"), {
            storeId: c.get("storeId")!,
            releaseId: c.req.param("releaseId"),
            actorId: c.get("session")!.user.id,
        });
        return c.json({ installation }, 201);
    }
);

router.post(
    "/themes/:installationId/consent",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        await acceptThemeConsent(c.get("db"), {
            storeId: c.get("storeId")!,
            installationId: c.req.param("installationId"),
            actorId: c.get("session")!.user.id,
        });
        return c.json({ ok: true });
    }
);

router.post(
    "/themes/:installationId/upgrade",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonLimited<{ releaseId?: unknown }>(c);
        if (typeof body.releaseId !== "string" || body.releaseId === "") {
            throw new CommerceError(
                "invalid_data",
                "releaseId is required"
            );
        }
        const installation = await upgradeTheme(
            c.get("db"),
            themeCache(c.env),
            {
                storeId: c.get("storeId")!,
                installationId: c.req.param("installationId"),
                releaseId: body.releaseId,
                actorId: c.get("session")!.user.id,
            }
        );
        return c.json({ installation });
    }
);

router.post(
    "/themes/:installationId/rollback",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const installation = await rollbackTheme(
            c.get("db"),
            themeCache(c.env),
            {
                storeId: c.get("storeId")!,
                installationId: c.req.param("installationId"),
                actorId: c.get("session")!.user.id,
            }
        );
        return c.json({ installation });
    }
);

router.post(
    "/themes/:installationId/activate",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        await activateTheme(c.get("db"), themeCache(c.env), {
            storeId: c.get("storeId")!,
            installationId: c.req.param("installationId"),
            actorId: c.get("session")!.user.id,
        });
        return c.json({ ok: true });
    }
);

router.post(
    "/themes/:installationId/deactivate",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        await deactivateTheme(c.get("db"), themeCache(c.env), {
            storeId: c.get("storeId")!,
            installationId: c.req.param("installationId"),
            actorId: c.get("session")!.user.id,
        });
        return c.json({ ok: true });
    }
);

router.patch(
    "/themes/:installationId/settings",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonLimited<{
            settings?: unknown;
            mode?: unknown;
        }>(c, 256 * 1024);
        const settings = objectField(body.settings ?? {}, "settings");
        if (body.mode !== "draft" && body.mode !== "publish") {
            throw new CommerceError(
                "invalid_data",
                'mode must be "draft" or "publish"'
            );
        }
        const installation = await updateThemeSettings(
            c.get("db"),
            themeCache(c.env),
            {
                storeId: c.get("storeId")!,
                installationId: c.req.param("installationId"),
                settings,
                mode: body.mode,
                actorId: c.get("session")!.user.id,
            }
        );
        return c.json({ installation });
    }
);

router.put(
    "/themes/:installationId/templates",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonLimited<{
            templates?: unknown;
            mode?: unknown;
        }>(c, 512 * 1024);
        const mode =
            body.mode === undefined || body.mode === "publish"
                ? "publish"
                : body.mode === "draft"
                  ? "draft"
                  : null;
        if (mode === null) {
            throw new CommerceError(
                "invalid_data",
                'mode must be "draft" or "publish"'
            );
        }
        const templates = objectField(body.templates, "templates");
        const installation = await publishThemeTemplates(
            c.get("db"),
            themeCache(c.env),
            {
                storeId: c.get("storeId")!,
                installationId: c.req.param("installationId"),
                templates,
                mode,
                knownSectionTypes: KNOWN_SECTION_TYPES,
                knownSlots: KNOWN_SLOTS,
                actorId: c.get("session")!.user.id,
            }
        );
        return c.json({ installation });
    }
);

router.delete(
    "/themes/:installationId/draft",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const installation = await discardThemeDraft(c.get("db"), {
            storeId: c.get("storeId")!,
            installationId: c.req.param("installationId"),
            actorId: c.get("session")!.user.id,
        });
        return c.json({ installation });
    }
);

router.delete(
    "/themes/:installationId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        await uninstallTheme(c.get("db"), themeCache(c.env), {
            storeId: c.get("storeId")!,
            installationId: c.req.param("installationId"),
            actorId: c.get("session")!.user.id,
        });
        return c.json({ ok: true });
    }
);

router.post(
    "/themes/:installationId/preview",
    requireSession,
    requireStore("header", "admin"),
    rateLimit("basic"),
    async (c) => {
        const storeId = c.get("storeId")!;
        const mode = c.req.query("mode") === "draft" ? "draft" : "published";
        const installation = await requireInstallation(
            c.get("db"),
            storeId,
            c.req.param("installationId")!
        );
        const token = await createThemePreviewToken(
            themePreviewSecret(c.env),
            {
                v: 1,
                storeId,
                installationId: installation.id,
                releaseId: installation.releaseId,
                draft: mode === "draft",
                exp: Date.now() + PREVIEW_TTL_MS,
            }
        );
        const store = await getStoreById(c.get("db"), storeId);
        const baseUrl = storefrontBaseUrl(c.env, store.domain);
        return c.json({
            token,
            url: `${baseUrl}/?themePreview=${encodeURIComponent(token)}`,
        });
    }
);

export { router };
