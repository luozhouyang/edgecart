/**
 * Better Auth CLI configuration file
 *
 * Docs: https://www.better-auth.com/docs/concepts/cli
 *
 * The runtime uses Cloudflare D1. The CLI only needs a local SQLite database
 * to introspect/generate the schema, so it uses better-sqlite3 in memory.
 */
import { stripe } from "@better-auth/stripe";
import { betterAuth, User } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { username } from "better-auth/plugins";
import Database from "better-sqlite3";
import { drizzle } from 'drizzle-orm/better-sqlite3';
import Stripe from "stripe";
import * as schema from './src/db/schemas';

const sqlite = new Database(":memory:");
const db = drizzle(sqlite, { schema });

// fake stripe configs for schema generation
// Pinned to the version bundled with the installed SDK. This config is only
// loaded by the Better Auth CLI (schema generation), not at runtime.
const stripeClient = new Stripe('secret', {
    apiVersion: '2026-11-18.endive',
})
const stripePlugin = stripe({
    stripeClient,
    stripeWebhookSecret: 'secret',
    createCustomerOnSignUp: true,
    subscription: {
        enabled: true,
        plans: [
            {
                name: "Basic",
                priceId: "price_123",
                annualDiscountPriceId: "price_456",
                limits: {
                    workspaces: 5,
                    storage: 10,
                }
            }
        ]
    }
})

export const auth: ReturnType<typeof betterAuth> = betterAuth({
    database: drizzleAdapter(db, { provider: 'sqlite' }),
    plugins: [
        username(),
        stripePlugin,
    ],
    socialProviders: {
        github: {
            clientId: process.env.GITHUB_CLIENT_ID || 'github-client-id',
            clientSecret: process.env.GITHUB_CLIENT_SECRET || 'github-client-secret',
        },
        google: {
            clientId: process.env.GOOGLE_CLIENT_ID || 'google-client-id',
            clientSecret: process.env.GOOGLE_CLIENT_SECRET || 'google-client-secret',
        },
    },
    emailAndPassword: {
        enabled: true,
        requireEmailVerification: true,
        sendResetPassword: async ({ user, url, token }: { user: User, url: string, token: string }, request?: Request) => {
            console.log(`Sending reset password email to ${user.email}`);
        },
        onPasswordReset: async ({ user }: { user: User }, request?: Request) => {
            console.log(`Password for user ${user.email} has been reset.`);
        }
    },
    emailVerification: {
        enabled: true,
        sendOnSignUp: true,
        sendOnSignIn: false,
        autoSignInAfterVerification: true,
        expiresIn: 5 * 60,
        onEmailVerification: async (user: User, request: Request | undefined) => {
            // your logic here
            console.log(`Email for user ${user.email} has been verified.`);
        },
        afterVerification: async (user: User, request: Request | undefined) => {
            // your logic here
            console.log(`Email for user ${user.email} has been verified.`);
        },
        sendVerificationEmail: async (
            ctx: { user: User, url: string, token: string },
            request: Request | undefined) => {
            console.log(`Sending verification email to: ${ctx.user.email}`);
        },
    },
});
