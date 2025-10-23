"use server";

import { authServer } from "@/lib/auth";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { headers } from "next/headers";

export async function getSession() {
    const headersList = await headers();
    const { env } = await getCloudflareContext({ async: true });
    const auth = authServer(env);
    try {
        const session = await auth.api.getSession({
            headers: headersList,
        });
        return session;
    } catch (error) {
        console.error("Error getting session:", error);
        return null;
    }
}

export async function logout() {
    const headersList = await headers();
    const { env } = await getCloudflareContext({ async: true });
    const auth = authServer(env);
    try {
        await auth.api.signOut({
            headers: headersList,
        });
    } catch (error) {
        console.error("Error signing out:", error);
    }
}