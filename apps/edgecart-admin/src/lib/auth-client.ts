import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
    baseURL: process.env.NEXT_PUBLIC_BASE_URL || "https://edgecart.uagents.app",
    emailAndPassword: {
        enabled: true,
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
    },
});

export const {
    signIn,
    signUp,
    signOut,
    useSession,
    getSession,
    forgetPassword,
    resetPassword,
    verifyEmail,
    sendVerificationEmail,
} = authClient;
