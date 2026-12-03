import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schemas";

/**
 * Creates the Drizzle client from the unified schema (commerce + Better Auth).
 * The database type is inferred from this factory, Drizzle's documented
 * `typeof db` pattern, so every package reuses the exact same schema types.
 */
export function createCommerceDatabase(client: D1Database) {
  return drizzle(client, { schema });
}

export type CommerceDatabase = ReturnType<typeof createCommerceDatabase>;
