import { NextRequest, NextResponse } from "next/server";
import { SiweMessage } from "siwe";
import { prisma } from "@/lib/db";
import { setSessionCookie, signSession } from "@/lib/auth";
import { isOurDomain, nonceCutoff } from "@/lib/siwe.server";

/**
 * Verify a SIWE signature, upsert the user, and hand out a session cookie.
 *
 * The client side does:
 *   1. fetch /api/auth/nonce -> nonce
 *   2. build a SiweMessage(nonce, domain, address, ...)
 *   3. ask wallet to sign the message string
 *   4. POST { message, signature } here
 */
export async function POST(req: NextRequest) {
  try {
    const { message, signature } = (await req.json()) as {
      message?: string;
      signature?: string;
    };
    if (!message || !signature) {
      return NextResponse.json({ error: "Missing message or signature" }, { status: 400 });
    }

    const siwe = new SiweMessage(message);

    if (!isOurDomain(siwe.domain, req)) {
      return NextResponse.json({ error: "Message was signed for another site" }, { status: 401 });
    }

    // The nonce must be ours, unused, and under 10 minutes old. Deleting it IS the
    // check, so two simultaneous requests can't both spend it, and a botched
    // signature still burns it.
    const spent = await prisma.authNonce.deleteMany({
      where: { nonce: siwe.nonce, createdAt: { gte: nonceCutoff() } },
    });
    if (spent.count !== 1) {
      return NextResponse.json({ error: "Sign-in request expired. Try again." }, { status: 400 });
    }

    // Also enforces the message's own expiry and not-before times, if it has any.
    const result = await siwe.verify(
      { signature, domain: siwe.domain, nonce: siwe.nonce },
      { suppressExceptions: true }
    );
    if (!result.success) {
      return NextResponse.json({ error: "Signature verification failed" }, { status: 401 });
    }

    const walletAddress = siwe.address.toLowerCase();

    // First time we've seen this wallet => create a stub user. The dashboard
    // will detect `onboardedAt == null` and route to the profile form.
    const user = await prisma.user.upsert({
      where: { walletAddress },
      create: { walletAddress },
      update: {},
    });

    const token = await signSession({ sub: user.id, addr: walletAddress });
    await setSessionCookie(token);

    return NextResponse.json({
      user: {
        id: user.id,
        walletAddress: user.walletAddress,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        onboarded: !!user.onboardedAt,
      },
    });
  } catch (e) {
    // SiweMessage constructor throws on malformed input; that's a client bug,
    // not a server failure, so surface as 400.
    console.error("[auth/verify]", e);
    return NextResponse.json({ error: "Invalid SIWE message" }, { status: 400 });
  }
}

export const dynamic = "force-dynamic";
