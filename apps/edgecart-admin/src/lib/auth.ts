import { getCloudflareContext } from "@opennextjs/cloudflare";
import { betterAuth, User } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../../src/db/schemas";
import { emails } from "./smtp";

export const authServer = async () => {
    const { env } = await getCloudflareContext({ async: true })
    const sql = postgres(env.HYPERDRIVE.connectionString, {
        max: 5,
    });
    const db = drizzle(sql, {
        schema: schema,
    });
    return betterAuth({
        appName: "edgecart",
        baseURL: env.BETTER_AUTH_URL,
        secret: env.BETTER_AUTH_SECRET,
        trustedOrigins: ["http://localhost:3000", "https://edgecart.uagents.app"],
        //...
        database: drizzleAdapter(db, {
            provider: "pg"
        }),
        emailAndPassword: {
            enabled: true,
            requireEmailVerification: true,
            sendResetPassword: async (data: { user: User, url: string, token: string }, request?: Request) => {
                await emails.sendEmailForPasswordReset(data, env);
            },
            onPasswordReset: async ({ user }) => {
                // your logic here
                console.log(`Password for user ${user.email} has been reset.`);
            },
        },
        emailVerification: {
            sendOnSignUp: true,
            sendOnSignIn: false,
            autoSignInAfterVerification: true,
            expiresIn: 5 * 60,
            onEmailVerification: async (user: User) => {
                // your logic here
                console.log(`Email for user ${user.email} has been verified.`);
            },
            afterEmailVerification: async (user: User) => {
                // your logic here
                console.log(`Email for user ${user.email} has been verified.`);
            },
            sendVerificationEmail: async (data: { user: User, url: string, token: string }, request?: Request) => {
                console.log(`Sending verification email to: ${data.user.email}`);
                await emails.sendEmailForVerification(data, env);
            },
        },
        session: {
            expiresIn: 1 * 24 * 60 * 60,
            disableSessionRefresh: true,
            freshAge: 0,
            cookieCache: {
                enabled: true,
                maxAge: 1 * 24 * 60 * 60,
            }
        },
        advanced: {
            database: {
                generateId: false,
            },
            ipAddress: {
                ipAddressHeaders: ["CF-Connecting-IP"],
            },
            rateLimit: {
                enabled: false,
            },
        }
    });
}
