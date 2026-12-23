import { createHash, randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser, verifyPassword } from "@/lib/auth";
import { sendEmail } from "@/lib/email";
import { appBaseUrl, describeEmailFailure } from "@/lib/email-verification";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** POST /api/me/email/change — request an email change; old email stays active. */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;
  const body = (await req.json().catch(() => ({}))) as {
    currentPassword?: unknown;
    newEmail?: unknown;
  };
  const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const newEmail = typeof body.newEmail === "string" ? body.newEmail.trim().toLowerCase() : "";
  if (!currentPassword) {
    return NextResponse.json({ error: "Current password is required." }, { status: 400 });
  }
  if (!EMAIL_RE.test(newEmail) || newEmail.length > 254) {
    return NextResponse.json({ error: "Enter a valid new email address." }, { status: 400 });
  }
  const user = await prisma.user.findUnique({
    where: { id: auth.user.id },
    select: { id: true, email: true, name: true, passwordHash: true },
  });
  if (!user) return NextResponse.json({ error: "Account not found." }, { status: 404 });
  if (!(await verifyPassword(currentPassword, user.passwordHash))) {
    return NextResponse.json({ error: "Current password is wrong." }, { status: 400 });
  }
  if (newEmail === user.email.toLowerCase()) {
    return NextResponse.json({ error: "That is already your email address." }, { status: 400 });
  }
  const taken = await prisma.user.findFirst({
    where: {
      id: { not: user.id },
      OR: [{ email: newEmail }, { pendingEmail: newEmail }],
    },
    select: { id: true },
  });
  if (taken) {
    return NextResponse.json({ error: "That email address is not available." }, { status: 400 });
  }
  const token = randomBytes(32).toString("hex");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await prisma.user.update({
    where: { id: user.id },
    data: {
      pendingEmail: newEmail,
      emailChangeTokenHash: tokenHash,
      emailChangeExpiresAt: expiresAt,
    },
  });
  const url = `${appBaseUrl()}/verify-email?change=${token}`;
  try {
    await sendEmail(
      newEmail,
      "Confirm your new TheTool email",
      `<p>Confirm this email address for your TheTool account (${user.email}).</p>
       <p><a href="${url}">Confirm new email</a> (expires in 24 hours).</p>
       <p>Until you confirm, your current email stays active. If you didn't request this, ignore this email.</p>`
    );
    return NextResponse.json({ ok: true, sent: true, pendingEmail: newEmail });
  } catch (err) {
    const raw = err instanceof Error ? err.message : "";
    if (process.env.NODE_ENV !== "production") {
      return NextResponse.json({
        ok: true,
        sent: false,
        pendingEmail: newEmail,
        error: describeEmailFailure(raw),
        devChangeUrl: url,
      });
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { pendingEmail: null, emailChangeTokenHash: null, emailChangeExpiresAt: null },
    });
    return NextResponse.json(
      { error: describeEmailFailure(raw) },
      { status: 502 }
    );
  }
}
