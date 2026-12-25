import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { isOwnerEmail } from "@/lib/auth";
import { requireAdmin } from "@/lib/admin-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PATCH /api/admin/users/[id]
 *   { isAdmin: boolean }     — grant/revoke admin
 *   { markVerified: true }   — admin marks that user's email verified (emailVerifiedAt = now)
 * DELETE /api/admin/users/[id] — delete the account (cascades their
 * projects, scans and intake jobs).
 * Guardrails: you cannot delete or demote yourself, and the owner
 * account can never be deleted or demoted.
 */
export async function PATCH(
  req: Request,
  { params }: { params: { id: string } }
) {
  const gate = await requireAdmin(req);
  if ("response" in gate) return gate.response;

  const body = (await req.json().catch(() => ({}))) as {
    isAdmin?: boolean;
    markVerified?: boolean;
  };

  if (body.markVerified === true) {
    const target = await prisma.user.findUnique({
      where: { id: params.id },
      select: { id: true, email: true, isAdmin: true, emailVerifiedAt: true },
    });
    if (!target) return NextResponse.json({ error: "User not found." }, { status: 404 });
    if (!target.emailVerifiedAt) {
      await prisma.user.update({
        where: { id: target.id },
        data: { emailVerifiedAt: new Date() },
      });
    }
    const verified = await prisma.user.findUnique({
      where: { id: target.id },
      select: { id: true, email: true, isAdmin: true, emailVerifiedAt: true },
    });
    return NextResponse.json({
      ok: true,
      user: {
        id: target.id,
        email: target.email,
        isAdmin: verified?.isAdmin ?? target.isAdmin,
        emailVerified: !!verified?.emailVerifiedAt,
        emailVerifiedAt: verified?.emailVerifiedAt?.toISOString() ?? null,
      },
    });
  }

  if (typeof body.isAdmin !== "boolean") {
    return NextResponse.json(
      { error: "isAdmin (boolean) or markVerified (true) is required." },
      { status: 400 }
    );
  }
  const target = await prisma.user.findUnique({ where: { id: params.id } });
  if (!target) return NextResponse.json({ error: "User not found." }, { status: 404 });
  if (!body.isAdmin && isOwnerEmail(target.email)) {
    return NextResponse.json({ error: "The owner account is always admin." }, { status: 400 });
  }
  if (!body.isAdmin && target.id === gate.user.id) {
    return NextResponse.json({ error: "You cannot revoke your own admin access." }, { status: 400 });
  }
  if (!body.isAdmin && target.isAdmin) {
    const adminCount = await prisma.user.count({ where: { isAdmin: true } });
    if (adminCount <= 1) {
      return NextResponse.json({ error: "Cannot remove the last admin." }, { status: 400 });
    }
  }
  await prisma.user.update({ where: { id: target.id }, data: { isAdmin: body.isAdmin } });
  return NextResponse.json({ ok: true, user: { id: target.id, email: target.email, isAdmin: body.isAdmin } });
}

export async function DELETE(
  req: Request,
  { params }: { params: { id: string } }
) {
  const gate = await requireAdmin(req);
  if ("response" in gate) return gate.response;

  const target = await prisma.user.findUnique({ where: { id: params.id } });
  if (!target) return NextResponse.json({ error: "User not found." }, { status: 404 });
  if (isOwnerEmail(target.email)) {
    return NextResponse.json({ error: "The owner account cannot be deleted." }, { status: 400 });
  }
  if (target.id === gate.user.id) {
    return NextResponse.json({ error: "You cannot delete your own account here." }, { status: 400 });
  }
  await prisma.user.delete({ where: { id: target.id } });
  return NextResponse.json({ ok: true });
}
