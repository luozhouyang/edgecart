import { env } from "cloudflare:workers";
import { betterAuth, User } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "@/db/schemas";
import { emails } from "./smtp";
import { trustedOrigins } from "./trusted-origins";

export const authServer = async () => {
    const db = drizzle(env.DB, { schema });

    return betterAuth({
        appName: "edgecart",
        baseURL: env.BETTER_AUTH_URL,
        secret: env.BETTER_AUTH_SECRET,
        trustedOrigins: trustedOrigins(),
        //...
        database: drizzleAdapter(db, {
            provider: "sqlite"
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
            ipAddress: {
                ipAddressHeaders: ["CF-Connecting-IP"],
            },
            rateLimit: {
                enabled: false,
            },
        }
    });
}
