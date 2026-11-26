import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  baseURL:
    import.meta.env.VITE_BASE_URL ||
    (typeof window !== "undefined" ? window.location.origin : undefined),
  emailAndPassword: {
    enabled: true,
  },
  advanced: {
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
  requestPasswordReset,
  resetPassword,
  verifyEmail,
  sendVerificationEmail,
} = authClient;
/**
 * Better Auth 1.7 renamed the client method (`forgetPassword` -> the
 * `/request-password-reset` endpoint). Keep the old name as an alias so the
 * existing form code reads naturally.
 */
export const forgetPassword = requestPasswordReset;
