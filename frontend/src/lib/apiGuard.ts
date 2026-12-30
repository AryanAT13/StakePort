import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { getSession, type SessionPayload } from "./auth";
import { prisma } from "./db";

/** Sent by the browser on writes: the wallet currently connected in the UI. */
const WALLET_HEADER = "x-wallet-address";

type Limit = { max: number; windowSeconds: number };
const HOUR = 3600;

/** Per signed-in user. The AI engine adds its own per-minute and global limits. */
export const LIMITS = {
  upload: { max: 60, windowSeconds: HOUR },
  prospectus: { max: 20, windowSeconds: HOUR },
  // Every fair value spends a search from a small monthly SerpAPI quota.
  fairValue: { max: 15, windowSeconds: 24 * HOUR },
  risk: { max: 60, windowSeconds: HOUR },
  trades: { max: 120, windowSeconds: HOUR },
} satisfies Record<string, Limit>;

/**
 * Count one request and say whether it is allowed. A single atomic statement, so
 * parallel requests on different instances can't slip past the limit.
 */
export async function allowRequest(key: string, { max, windowSeconds }: Limit): Promise<boolean> {
  const now = new Date();
  // As text, so the database's own time zone setting can't shift the comparison.
  const nowUtc = now.toISOString();
  const resetUtc = new Date(now.getTime() + windowSeconds * 1000).toISOString();
  const [row] = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimit" AS r ("key", "count", "resetAt")
    VALUES (${key}, 1, CAST(${resetUtc}::text AS timestamp))
    ON CONFLICT ("key") DO UPDATE SET
      "count"   = CASE WHEN r."resetAt" <= CAST(${nowUtc}::text AS timestamp) THEN 1 ELSE r."count" + 1 END,
      "resetAt" = CASE WHEN r."resetAt" <= CAST(${nowUtc}::text AS timestamp) THEN EXCLUDED."resetAt" ELSE r."resetAt" END
    RETURNING "count"`;
  // Occasional sweep, so counters of users who never return don't pile up.
  if (Math.random() < 0.01) {
    await prisma.rateLimit.deleteMany({ where: { resetAt: { lt: now } } }).catch(() => {});
  }
  return row!.count <= max;
}

type Guarded = { session: SessionPayload; error?: never } | { session?: never; error: NextResponse };

const refuse = (status: number, code: string, error: string): Guarded => ({
  error: NextResponse.json({ error, code }, { status }),
});

/**
 * Gate for routes that write or cost money: signed in, connected with the same
 * wallet, and under the limit.
 *
 * The session cookie is what proves identity. The wallet header catches an honest
 * mix-up: someone signs in, switches account in MetaMask, and would otherwise
 * keep acting as the old account without noticing.
 */
export async function requireUser(req: NextRequest, limit?: keyof typeof LIMITS): Promise<Guarded> {
  const session = await getSession();
  if (!session) return refuse(401, "signed_out", "Sign in first.");

  if (req.headers.get(WALLET_HEADER)?.toLowerCase() !== session.addr) {
    return refuse(403, "wallet_mismatch", "Connect the wallet you signed in with, then try again.");
  }

  if (limit) {
    try {
      if (!(await allowRequest(`${limit}:${session.sub}`, LIMITS[limit]))) {
        return refuse(429, "rate_limited", "Too many requests. Try again later.");
      }
    } catch (e) {
      // Without a counter we can't bound the cost, so refuse.
      console.error("[rate-limit]", e);
      return refuse(503, "unavailable", "Temporarily unavailable. Try again shortly.");
    }
  }
  return { session };
}
