import { toPlainText } from '@react-email/render';
import { User } from "better-auth";
import nodemailer from "nodemailer";

// Create reusable transporter object using SMTP transport
const createTransporter = (env: CloudflareEnv) => {
    const config = {
        host: env.SMTP_HOST,
        port: parseInt(env.SMTP_PORT || '465'),
        secure: env.SMTP_SECURE === 'true',
        auth: {
            user: env.SMTP_USER,
            pass: env.SMTP_PASS,
        },
        defaults: {
            from: env.SMTP_USER,
        }
    }
    console.log(`SMTP: ${config.host}:${config.port} secure=${config.secure}`)
    return nodemailer.createTransport(config)
}

async function sendEmail({ to, subject, html, text }: {
    to: string,
    subject: string,
    html: string,
    text: string,
}, env: CloudflareEnv) {
    // Local development without SMTP: don't fail auth flows, just log the link.
    if (!env.SMTP_HOST || !env.SMTP_USER) {
        console.warn(`[email skipped] no SMTP configured; to=${to} subject=${subject}`)
        return { success: true as const, skipped: true as const }
    }

    try {
        const transporter = createTransporter(env)

        // Verify SMTP connection configuration
        await transporter.verify()

        const mailOptions = {
            from: env.SMTP_USER,
            to,
            subject,
            html: html, // HTML content
            text: text, // Plain text fallback (strip HTML tags)
        }

        const info = await transporter.sendMail(mailOptions)
        console.log('Email sent successfully:', info.messageId)

        return { success: true, messageId: info.messageId }
    } catch (error) {
        console.error('Error sending email:', error)
        throw new Error(`Failed to send email: ${error instanceof Error ? error.message : 'Unknown error'}`)
    }
}

const sendEmailForPasswordReset = async (data: {
    user: User,
    url: string,
    token: string
}, env: CloudflareEnv) => {
    const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2 style="color: #333; text-align: center;">Reset your password</h2>
            <div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px; text-align: center; margin: 20px 0;">
                <p style="font-size: 16px; color: #666; margin-bottom: 10px;">Click the button below to reset your password:</p>
                <a href="${data.url}?token=${data.token}" style="display: inline-block; padding: 10px 20px; background-color: #007bff; color: #fff; text-decoration: none; border-radius: 5px;">Reset Password</a>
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
}

const sendEmailForVerification = async (
    data: { user: User, url: string, token: string },
    env: CloudflareEnv
) => {
    const html = `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <h2 style="color: #333; text-align: center;">Verify your email</h2>
            <div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px; text-align: center; margin: 20px 0;">
                <p style="font-size: 16px; color: #666; margin-bottom: 10px;">Click the button below to verify your email:</p>
                <a href="${data.url}?token=${data.token}" style="display: inline-block; padding: 10px 20px; background-color: #007bff; color: #fff; text-decoration: none; border-radius: 5px;">Verify Email</a>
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
}


export const emails = {
    sendEmailForPasswordReset,
    sendEmailForVerification,
};

