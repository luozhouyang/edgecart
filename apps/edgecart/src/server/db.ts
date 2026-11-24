import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import type { CommerceDatabase } from "@edgecart/commerce";
import * as schema from "@/db/schemas";

let cached: { binding: unknown; db: CommerceDatabase } | null = null;

/**
 * D1 bindings are stable inside a Worker isolate. Cache the Drizzle wrapper.
 */
export function getDb(): CommerceDatabase {
    if (!cached || cached.binding !== env.DB) {
        cached = {
            binding: env.DB,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            db: drizzle(env.DB as any, { schema }) as unknown as CommerceDatabase,
        };
    }

    return cached.db;
}
