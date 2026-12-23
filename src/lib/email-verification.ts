import { createEmailVerificationToken } from "@/lib/auth";
import { sendEmail } from "@/lib/email";

/**
 * App public base URL for links inside emails. Same env var the password
 * reset email uses.
 */
export function appBaseUrl(): string {
  return process.env.NEXT_PUBLIC_APP_URL || "https://app-green-ten-35.vercel.app";
}

export type SendVerificationResult = {
  sent: boolean;
  error?: string;
  /** Local-development fallback so verification works without an email provider. */
  devVerifyUrl?: string;
};

/** Turn provider/config failures into actionable text without leaking secrets. */
export function describeEmailFailure(message: string): string {
  if (/RESEND_API_KEY is not set/i.test(message)) {
    return "Email is not configured — add RESEND_API_KEY in Settings → Email.";
  }
  if (/Resend error 401/i.test(message)) {
    return "Resend rejected the API key (401) — update RESEND_API_KEY in Settings → Email.";
  }
  if (
    /Resend error 403/i.test(message) &&
    /(testing emails|verify a domain|not verified|own email|domain)/i.test(message)
  ) {
    return "Resend's default sender onboarding@resend.dev only emails your Resend account address — set RESEND_FROM to a verified domain in Settings → Email.";
  }
  if (/Resend error 422/i.test(message)) {
    return "Resend rejected the sender or recipient — check RESEND_FROM in Settings → Email.";
  }
  if (/Resend error \d+/i.test(message)) {
    return "Resend could not send the email right now — check RESEND_API_KEY and RESEND_FROM in Settings → Email.";
  }
  return "The verification email could not be sent right now.";
}

/**
 * Send the "verify your email" message. Returns structured status; failures
 * never fail registration. In non-production a copyable verification link is
 * returned as a fallback when email delivery is unavailable.
 */
export async function sendVerificationEmail(user: {
  id: string;
  email: string;
  name?: string | null;
}): Promise<SendVerificationResult> {
  let url = "";
  try {
    const token = await createEmailVerificationToken(user);
    url = `${appBaseUrl()}/verify/${token}`;
    await sendEmail(
      user.email,
      "Verify your TheTool email",
      `<p>Confirm this email address for your TheTool account.</p>
       <p><a href="${url}">Verify your email</a> (expires in 24 hours).</p>
       <p>If you didn't create this account, ignore this email.</p>`
    );
    return { sent: true };
  } catch (err) {
    const raw = err instanceof Error ? err.message : "";
    console.error("[email-verification] send failed:", err);
    return {
      sent: false,
      error: describeEmailFailure(raw),
      ...(process.env.NODE_ENV !== "production" && url
        ? { devVerifyUrl: url }
        : {}),
    };
  }
}
