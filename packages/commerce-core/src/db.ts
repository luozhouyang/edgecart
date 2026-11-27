import type { DrizzleD1Database } from "drizzle-orm/d1";

// The admin/store workers may include additional schemas (e.g. Better Auth).
// Services only rely on the typed table objects they import, so the schema
// generic is intentionally permissive at this boundary.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CommerceDatabase = DrizzleD1Database<any>;
