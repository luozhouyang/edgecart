import { env } from "cloudflare:workers";
import {
    createCommerceDatabase,
    type CommerceDatabase,
} from "@edgecart/commerce";

let cached: { binding: D1Database; db: CommerceDatabase } | null = null;

/**
 * D1 bindings are stable inside a Worker isolate. The database type is
 * inferred from the unified commerce + Better Auth schema, so services and
 * routes share one strict query surface.
 */
export function getDb(): CommerceDatabase {
    if (!cached || cached.binding !== env.DB) {
        cached = {
            binding: env.DB,
            db: createCommerceDatabase(env.DB),
        };
    }

    return cached.db;
}
