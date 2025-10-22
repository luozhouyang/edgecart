import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

export const auth = (env: CloudflareEnv) => {
    const db = drizzle({
        client: new Pool({
            connectionString: env.POSTGRES_CONNECTION_URL,
        })
    });
    return betterAuth({
        //...
        database: drizzleAdapter(db, {
            provider: "pg"
        }),
    });
}
