import { uploadsBucket } from "@/server/bindings";
import { env as workerEnv } from "cloudflare:workers";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    cleanupOrphanUploads,
    CommerceError,
    listUploadObjectsForStore,
    recordUploadedObject,
    UPLOAD_CLEANUP_BATCH,
    UPLOAD_OBJECT_LIST_LIMIT,
    uploadObjectUrl,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const IMAGE_TYPES: Record<string, { extension: string; matches: (bytes: Uint8Array) => boolean }> = {
    "image/png": {
        extension: "png",
        matches: (bytes) =>
            bytes.length > 8 &&
            bytes[0] === 0x89 &&
            bytes[1] === 0x50 &&
            bytes[2] === 0x4e &&
            bytes[3] === 0x47,
    },
    "image/jpeg": {
        extension: "jpg",
        matches: (bytes) =>
            bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8,
    },
    "image/gif": {
        extension: "gif",
        matches: (bytes) =>
            bytes.length > 6 &&
            bytes[0] === 0x47 &&
            bytes[1] === 0x49 &&
            bytes[2] === 0x46,
    },
    "image/webp": {
        extension: "webp",
        matches: (bytes) =>
            bytes.length > 12 &&
            bytes[0] === 0x52 &&
            bytes[1] === 0x49 &&
            bytes[2] === 0x46 &&
            bytes[3] === 0x46 &&
            bytes[8] === 0x57 &&
            bytes[9] === 0x45 &&
            bytes[10] === 0x42 &&
            bytes[11] === 0x50,
    },
    "image/avif": {
        extension: "avif",
        matches: (bytes) =>
            bytes.length > 12 &&
            bytes[4] === 0x66 &&
            bytes[5] === 0x74 &&
            bytes[6] === 0x79 &&
            bytes[7] === 0x70 &&
            bytes[8] === 0x61 &&
            bytes[9] === 0x76 &&
            bytes[10] === 0x69 &&
            bytes[11] === 0x66,
    },
};

/**
 * Reads the request body with a hard byte cap enforced while streaming.
 * Content-Length is only a hint: a chunked upload has none, so buffering the
 * whole body before checking its size would let a caller spend arbitrary
 * Worker memory.
 */
async function readUploadBytes(
    request: Request,
    maxBytes: number
): Promise<Uint8Array<ArrayBuffer>> {
    const body = request.body;
    if (!body) {
        return new Uint8Array(0);
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel();
            throw new CommerceError(
                "invalid_data",
                "Image must be 5 MiB or smaller"
            );
        }
        chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return bytes;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}

function bucket(env: Env | undefined): R2Bucket {
    const uploads = uploadsBucket(env);
    if (!uploads) {
        throw new CommerceError(
            "not_allowed",
            "File uploads are not configured for this deployment",
            "uploads_unavailable"
        );
    }
    return uploads;
}

router.post(
    "/uploads",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const contentType = (c.req.header("content-type") ?? "")
            .split(";")[0]
            .trim()
            .toLowerCase();
        const type = IMAGE_TYPES[contentType];
        if (!type) {
            throw new CommerceError(
                "invalid_data",
                "Only PNG, JPEG, GIF, WebP and AVIF images are supported"
            );
        }

        const declared = Number(c.req.header("content-length"));
        if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
            throw new CommerceError(
                "invalid_data",
                "Image must be 5 MiB or smaller"
            );
        }

        const buffer = await readUploadBytes(c.req.raw, MAX_UPLOAD_BYTES);
        if (buffer.byteLength === 0) {
            throw new CommerceError("invalid_data", "Image is empty");
        }
        if (!type.matches(buffer)) {
            throw new CommerceError(
                "invalid_data",
                "File content does not match an image content type"
            );
        }

        const storeId = c.get("storeId")!;
        const file = `${crypto.randomUUID()}.${type.extension}`;
        const key = `stores/${storeId}/${file}`;
        await bucket(c.env).put(key, buffer, {
            httpMetadata: { contentType },
        });

        try {
            await recordUploadedObject(c.get("db"), {
                storeId,
                r2Key: key,
                contentType,
                size: buffer.byteLength,
                sha256: await sha256Hex(buffer),
            });
        } catch (error) {
            // Registration feeds orphan cleanup; a bookkeeping failure must
            // not turn a successful upload into an error. The object is still
            // served, it just will not be swept automatically.
            console.error("Failed to record uploaded object", error);
        }

        return c.json(
            {
                upload: {
                    key,
                    url: uploadObjectUrl(storeId, key),
                    contentType: contentType,
                    size: buffer.byteLength,
                },
            },
            201
        );
    }
);

router.get(
    "/uploads/objects",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const uploads = await listUploadObjectsForStore(
            c.get("db"),
            c.get("storeId")!,
            UPLOAD_OBJECT_LIST_LIMIT
        );
        return c.json({ uploads, count: uploads.length });
    }
);

router.post(
    "/uploads/cleanup",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const dryRun =
            String(
                (
                    (c.env ?? workerEnv) as {
                        UPLOAD_CLEANUP_DRY_RUN?: string;
                    }
                ).UPLOAD_CLEANUP_DRY_RUN ?? "true"
            ) !== "false";
        const cleanup = await cleanupOrphanUploads(
            c.get("db"),
            bucket(c.env),
            new Date(),
            UPLOAD_CLEANUP_BATCH,
            c.get("storeId")!,
            { dryRun }
        );
        return c.json({ cleanup });
    }
);

router.get("/uploads/:storeId/:file", async (c) => {
    const storeId = c.req.param("storeId");
    const file = c.req.param("file");
    if (!/^[a-zA-Z0-9-]+\.[a-z0-9]+$/.test(file)) {
        throw new CommerceError("not_found", "File not found");
    }

    const object = await bucket(c.env).get(`stores/${storeId}/${file}`);
    if (!object) {
        throw new CommerceError("not_found", "File not found");
    }

    return new Response(object.body, {
        headers: {
            "Content-Type":
                object.httpMetadata?.contentType ?? "application/octet-stream",
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
            ETag: object.httpEtag,
        },
    });
});

export { router };
