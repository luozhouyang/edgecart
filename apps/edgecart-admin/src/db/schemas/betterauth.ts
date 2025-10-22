import {
    boolean,
    index,
    integer,
    pgTable,
    text,
    timestamp,
} from "drizzle-orm/pg-core";
import { generateId } from "./utils";

export const user = pgTable("user", {
    id: text("id").primaryKey().notNull().$default(() => generateId("usr")),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text("image"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
        .defaultNow()
        .$onUpdate(() => /* @__PURE__ */ new Date())
        .notNull(),
    username: text("username").unique(),
    displayUsername: text("display_username"),
    stripeCustomerId: text("stripe_customer_id"),
}, (table) => [
    index("ix_user_created_at").on(table.createdAt),
]);

export const session = pgTable("session", {
    id: text("id").primaryKey().notNull().$default(() => generateId("sess")),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
        .$onUpdate(() => /* @__PURE__ */ new Date())
        .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
}, (table) => [
    index("ix_session_user_id").on(table.userId),
    index("ix_session_created_at").on(table.createdAt),
]);

export const account = pgTable("account", {
    id: text("id").primaryKey().notNull().$default(() => generateId("acc")),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
        .notNull()
        .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
        .$onUpdate(() => /* @__PURE__ */ new Date())
        .notNull(),
}, (table) => [
    index("ix_account_user_id").on(table.userId),
]);

export const verification = pgTable("verification", {
    id: text("id").primaryKey().notNull().$default(() => generateId("ver")),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
        .defaultNow()
        .$onUpdate(() => /* @__PURE__ */ new Date())
        .notNull(),
}, (table) => [
    index("ix_verification_identifier").on(table.identifier),
]);

export const subscription = pgTable("subscription", {
    id: text("id").primaryKey().notNull().$default(() => generateId("subs")),
    plan: text("plan").notNull(),
    referenceId: text("reference_id").notNull(),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    status: text("status").default("incomplete"),
    periodStart: timestamp("period_start"),
    periodEnd: timestamp("period_end"),
    trialStart: timestamp("trial_start"),
    trialEnd: timestamp("trial_end"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").default(false),
    seats: integer("seats"),
}, (table) => [
    index("ix_subscription_plan").on(table.plan),
    index("ix_subscription_reference_id").on(table.referenceId),
    index("ix_subscription_stripe_customer_id").on(table.stripeCustomerId),
    index("ix_subscription_stripe_subscription_id").on(table.stripeSubscriptionId),
]);

