import nodemailer from "nodemailer";
import type { EmailTransport, OutboundEmail } from "./types";

export interface EmailTransportEnv {
  /** Cloudflare Email Service `send_email` binding (typed by workers-types). */
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  /** Used only to supply a local-development default sender when unset. */
  BETTER_AUTH_URL?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_SECURE?: string;
}

const LOCAL_EMAIL_FROM = "noreply@example.com";

export function isLocalAuthUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const hostname = new URL(value).hostname;
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * Picks a transport from the environment:
 *
 * 1. SMTP (nodemailer) when `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS` are set.
 * 2. Cloudflare Email Service (`send_email` binding) otherwise, including
 *    local development where the binding is simulated.
 *
 * Returns `null` when neither is configured; callers then log and leave
 * queued emails pending instead of failing checkout or burning retries.
 */
export function createEmailTransportFromEnv(
  env: EmailTransportEnv
): EmailTransport | null {
  const configuredFrom = env.EMAIL_FROM?.trim() || env.SMTP_USER?.trim();
  const smtpConfigured = Boolean(
    env.SMTP_HOST?.trim() && env.SMTP_USER?.trim() && env.SMTP_PASS
  );

  if (smtpConfigured && configuredFrom) {
    return smtpTransport(env, configuredFrom);
  }

  if (env.EMAIL) {
    const fromAddress =
      configuredFrom ||
      (isLocalAuthUrl(env.BETTER_AUTH_URL) ? LOCAL_EMAIL_FROM : "");
    if (fromAddress) {
      return cloudflareEmailTransport(env.EMAIL, fromAddress);
    }
  }

  return null;
}

function cloudflareEmailTransport(
  binding: SendEmail,
  fromAddress: string
): EmailTransport {
  return {
    provider: "cloudflare_email",
    async send(message: OutboundEmail) {
      const result = await binding.send({
        from: message.fromName
          ? { email: fromAddress, name: message.fromName }
          : fromAddress,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
      });
      return { messageId: result.messageId };
    },
  };
}

function smtpTransport(
  env: EmailTransportEnv,
  fromAddress: string
): EmailTransport {
  return {
    provider: "smtp",
    async send(message: OutboundEmail) {
      const transporter = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: Number.parseInt(env.SMTP_PORT || "465", 10),
        secure: env.SMTP_SECURE === "true",
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      });

      try {
        const info = await transporter.sendMail({
          from: message.fromName
            ? { name: message.fromName, address: fromAddress }
            : fromAddress,
          to: message.to,
          subject: message.subject,
          html: message.html,
          text: message.text,
        });
        return { messageId: info.messageId };
      } finally {
        transporter.close();
      }
    },
  };
}
