import nodemailer from "nodemailer";
import type { EmailTransport, OutboundEmail } from "./types";

export interface EmailTransportEnv {
  /** Cloudflare Email Service `send_email` binding (typed by workers-types). */
  EMAIL?: SendEmail;
  EMAIL_FROM?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_SECURE?: string;
}

/**
 * Picks a transport from the environment, in order of preference:
 *
 * 1. Cloudflare Email Service (`send_email` binding) — the native Workers
 *    path, recommended for production and emulated locally by wrangler.
 * 2. SMTP (nodemailer) — for deployers who already have an SMTP provider.
 *
 * Returns `null` when neither is configured; callers then log and leave
 * queued emails pending instead of failing checkout or burning retries.
 */
export function createEmailTransportFromEnv(
  env: EmailTransportEnv
): EmailTransport | null {
  const fromAddress = env.EMAIL_FROM?.trim() || env.SMTP_USER?.trim();
  if (!fromAddress) {
    return null;
  }

  if (env.EMAIL) {
    return cloudflareEmailTransport(env.EMAIL, fromAddress);
  }

  if (env.SMTP_HOST?.trim() && env.SMTP_USER?.trim() && env.SMTP_PASS) {
    return smtpTransport(env, fromAddress);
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
