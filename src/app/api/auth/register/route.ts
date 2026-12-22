import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  hashPassword,
  createSessionToken,
  sessionCookie,
  validatePassword,
} from "@/lib/auth";
import { sendVerificationEmail } from "@/lib/email-verification";

export async function POST(req: Request) {
  const { enforceRateLimit } = await import("@/lib/rate-limit");
  const limited = await enforceRateLimit(req);
  if (limited) return limited;

  const { email, password, name } = await req.json().catch(() => ({}));
  if (!email || typeof email !== "string" || !password || typeof password !== "string") {
    return NextResponse.json(
      { error: "Email and password are required." },
      { status: 400 }
    );
  }
  const normalized = email.trim().toLowerCase();
  const displayName = typeof name === "string" && name.trim() ? name.trim() : null;
  const pwError = validatePassword(password, {
    email: normalized,
    name: displayName,
  });
  if (pwError) {
    return NextResponse.json({ error: pwError }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({
    where: { email: normalized },
  });
  if (existing) {
    return NextResponse.json({
      ok: true,
      message: "If this email is already registered, you can sign in with it instead.",
    });
  }

  // First account ever becomes the admin (bootstrap). The "is there an admin
  // yet?" check and the insert run in ONE transaction under a Postgres
  // advisory lock, so two sign-ups racing on an admin-less database are
  // serialised: the first becomes admin, the second sees adminCount = 1 and
  // stays a normal user. (Multiple admins can still be granted later via
  // PATCH /api/admin/users/[id] — only the bootstrap decision is exclusive.)
  const passwordHash = await hashPassword(password);
  let user: { id: string; email: string; name: string | null };
  try {
    user = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ideas-app:first-admin-bootstrap'))`;
      const adminCount = await tx.user.count({ where: { isAdmin: true } });
      return tx.user.create({
        data: {
          email: normalized,
          passwordHash,
          name: displayName,
          isAdmin: adminCount === 0,
        },
        select: { id: true, email: true, name: true },
      });
    });
  } catch (err) {
    // Two concurrent registrations for the same email: the unique constraint
    // picked one winner — answer the loser like the "already registered" case.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return NextResponse.json({
        ok: true,
        message: "If this email is already registered, you can sign in with it instead.",
      });
    }
    throw err;
  }

  // New accounts are unverified until they click the emailed link; AI routes
  // return 403 in the meantime. A failed send never fails registration.
  const verification = await sendVerificationEmail(user);

  const token = await createSessionToken(user);
  const res = NextResponse.json({
    user,
    verificationSent: verification.sent,
    ...(verification.devVerifyUrl
      ? { devVerifyUrl: verification.devVerifyUrl }
      : {}),
    ...(verification.error ? { verificationError: verification.error } : {}),
  });
  res.headers.set("Set-Cookie", sessionCookie(token));
  return res;
}
