import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/apiGuard";
import { prisma } from "@/lib/db";

/**
 * Update the signed-in user's profile. Used by the onboarding form
 * (first-time submit) and by the settings page (subsequent edits).
 *
 * We intentionally do not allow editing `walletAddress` — it's the auth key.
 */
export async function PATCH(req: NextRequest) {
  const { session, error } = await requireUser(req);
  if (error) return error;

  const body = (await req.json().catch(() => null)) as {
    displayName?: string | null;
    avatarUrl?: string | null;
    interests?: string[];
    riskProfile?: string;
    ageConfirmed?: boolean;
  } | null;
  if (!body) return NextResponse.json({ error: "Invalid body" }, { status: 400 });

  // Light validation — we don't trust the client even though the cookie is
  // signed. Display name length cap, risk profile whitelist, etc.
  // `undefined` (field not sent) must stay undefined, meaning "leave it alone".
  // Only an explicit null or "" clears a field.
  const text = (v: unknown, max: number) =>
    v === undefined ? undefined : String(v ?? "").trim().slice(0, max) || null;
  const displayName = text(body.displayName, 40);
  const avatarUrl = text(body.avatarUrl, 500);
  const interests = Array.isArray(body.interests)
    ? JSON.stringify(body.interests.slice(0, 10).map((s) => String(s).slice(0, 30)))
    : undefined;
  const riskProfile =
    body.riskProfile && ["conservative", "moderate", "aggressive"].includes(body.riskProfile)
      ? body.riskProfile
      : undefined;

  const user = await prisma.user.update({
    where: { id: session.sub },
    data: {
      ...(displayName !== undefined ? { displayName } : {}),
      ...(avatarUrl !== undefined ? { avatarUrl } : {}),
      ...(interests !== undefined ? { interests } : {}),
      ...(riskProfile !== undefined ? { riskProfile } : {}),
      ...(typeof body.ageConfirmed === "boolean" ? { ageConfirmed: body.ageConfirmed } : {}),
      // Treat the first profile PATCH as "completed onboarding". The
      // dashboard uses this to stop redirecting back to /onboarding.
      onboardedAt: new Date(),
    },
  });

  return NextResponse.json({
    user: {
      id: user.id,
      walletAddress: user.walletAddress,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      ageConfirmed: user.ageConfirmed,
      interests: user.interests ? (JSON.parse(user.interests) as string[]) : [],
      riskProfile: user.riskProfile,
      onboarded: !!user.onboardedAt,
    },
  });
}

export const dynamic = "force-dynamic";
