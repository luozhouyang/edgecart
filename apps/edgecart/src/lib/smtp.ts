import { toPlainText } from '@react-email/render';
import { User } from "better-auth";
import { createEmailTransportFromEnv, isLocalAuthUrl } from "@/lib/emails/transport";

/**
 * Better Auth mail (verification, password reset).
 *
 * Order confirmations are sent by the outbox worker; both paths share the
 * transport factory in `lib/emails/transport.ts`, so the `send_email` binding
 * and SMTP configuration are interpreted identically. Cloudflare Email
 * Sending is the default; configured SMTP takes priority. Local development
 * without a configured transport logs and skips instead of failing sign-up.
 */
async function sendEmail({ to, subject, html, text }: {
    to: string,
    subject: string,
    html: string,
    text: string,
}, env: Env) {
    const transport = createEmailTransportFromEnv(env);

    if (!transport) {
        console.warn(`[email skipped] no email transport configured; to=${to} subject=${subject}`)
        return { success: true as const, skipped: true as const }
    }

    try {
        const result = await transport.send({ to, subject, html, text });
        console.log('Email sent successfully:', result.messageId)

        return { success: true, messageId: result.messageId }
    } catch (error) {
        console.error('Error sending email:', error)
        throw new Error(`Failed to send email: ${error instanceof Error ? error.message : 'Unknown error'}`)
    }
}

function logLocalLink(env: Env, subject: string, url: string) {
    if (isLocalAuthUrl(env.BETTER_AUTH_URL)) {
        console.log(`[local email] ${subject}: ${url}`);
    }
}

const sendEmailForPasswordReset = async (data: {
    user: User,
    url: string,
    token: string
}, env: Env) => {
    const resetUrl = `${data.url}?token=${data.token}`;
    const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2 style="color: #333; text-align: center;">Reset your password</h2>
            <div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px; text-align: center; margin: 20px 0;">
                <p style="font-size: 16px; color: #666; margin-bottom: 10px;">Click the button below to reset your password:</p>
                <a href="${resetUrl}" style="display: inline-block; padding: 10px 20px; background-color: #007bff; color: #fff; text-decoration: none; border-radius: 5px;">Reset Password</a>
            </div>
            <p style="color: #666; font-size: 14px; text-align: center;">This link will expire in 1 hour.</p>
        </div>
    `;
    const text = toPlainText(html)
    await sendEmail({
        to: data.user.email,
        subject: "Reset your password",
        html: html,
        text: text,
    }, env);
    logLocalLink(env, "Reset password", resetUrl);
}

const sendEmailForVerification = async (
    data: { user: User, url: string, token: string },
    env: Env
) => {
    // Better Auth already builds this URL with the token and callbackURL.
    const verificationUrl = data.url;
    const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2 style="color: #333; text-align: center;">Verify your email</h2>
            <div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px; text-align: center; margin: 20px 0;">
                <p style="font-size: 16px; color: #666; margin-bottom: 10px;">Click the button below to verify your email:</p>
                <a href="${verificationUrl}" style="display: inline-block; padding: 10px 20px; background-color: #007bff; color: #fff; text-decoration: none; border-radius: 5px;">Verify Email</a>
            </div>
            <p style="color: #666; font-size: 14px; text-align: center;">This link will expire in 15 minutes.</p>
        </div>
    `;
    const text = toPlainText(html);
    await sendEmail({
        to: data.user.email,
        subject: "Verify your email",
        html: html,
        text: text,
    }, env);
    logLocalLink(env, "Verify email", verificationUrl);
}


export const emails = {
    sendEmailForPasswordReset,
    sendEmailForVerification,
};

