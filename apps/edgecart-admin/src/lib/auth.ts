import { betterAuth, User } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../../src/db/schemas";
import { emails } from "./smtp";

export const authServer = (env: CloudflareEnv) => {
    const db = drizzle({
        client: new Pool({
            connectionString: env.POSTGRES_CONNECTION_URL,
        }),
        schema: schema,
    });
    return betterAuth({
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
        }
    });
}
