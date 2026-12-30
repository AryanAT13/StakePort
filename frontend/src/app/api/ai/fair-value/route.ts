import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { callAiEngine, publicStatus } from "@/lib/aiEngine";
import { requireUser } from "@/lib/apiGuard";
import { toFairValueEstimate, type EngineFairValue } from "@/lib/fairValue";
import { normalizeAddress, resolveAsset } from "@/lib/assetMetadata";

/**
 * ML fair-value oracle proxy.
 *
 * Unlike the prospectus, fair value is time-sensitive — Chrono24 prices move,
 * Zillow comps change — so we apply a TTL and refresh in the background when
 * the cache is older than that.
 *
 * The engine's full answer is stored in `fairValueRaw`, so cached responses carry
 * the same transparency fields (listing counts, price range) as fresh ones.
 */
const TTL_HOURS = 24;

type CachedRow = {
  fairValue: number | null;
  fairValueCategory: string | null;
  fairValueStatus: string | null;
  fairValueRaw: string | null;
  fairValueAt: Date | null;
};

function fromCache(row: CachedRow) {
  let raw: Partial<EngineFairValue> = {};
  try {
    raw = JSON.parse(row.fairValueRaw ?? "{}");
  } catch {
    // Unreadable snapshot: the columns below are still valid.
  }
  return {
    ...toFairValueEstimate({
      ...raw,
      predicted_price: row.fairValue ?? 0,
      category: row.fairValueCategory ?? "GENERAL",
      status: row.fairValueStatus ?? "",
    }),
    generatedAt: row.fairValueAt,
    cached: true,
  };
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { address?: string } | null;
  const address = body?.address ? normalizeAddress(body.address) : null;
  if (!address) return NextResponse.json({ error: "Invalid address" }, { status: 400 });

  const cacheKey = address.toLowerCase();
  const cached = await prisma.assetMetadata.findUnique({ where: { contractAddress: cacheKey } });

  const fresh =
    cached?.fairValue != null &&
    cached.fairValueAt &&
    Date.now() - cached.fairValueAt.getTime() < TTL_HOURS * 3600_000;

  if (cached && fresh) {
    return NextResponse.json(fromCache(cached));
  }

  // Refreshing costs a paid search, so it needs a signed-in user under the limit.
  // Everyone else still gets the last known value, if there is one.
  const { error } = await requireUser(req, "fairValue");
  if (error) {
    return cached?.fairValue != null
      ? NextResponse.json({ ...fromCache(cached), stale: true })
      : error;
  }

  const asset = await resolveAsset(address);

  const aiRes = await callAiEngine("/api/fair-value", { name: asset.name }, req);

  if (!aiRes.ok) {
    // If we have a stale cached value, prefer it over a hard failure — the
    // UI can still render with a "data may be stale" badge.
    if (cached?.fairValue != null) {
      return NextResponse.json({ ...fromCache(cached), stale: true });
    }
    const detail = await aiRes.text().catch(() => "");
    console.error("[ai/fair-value] engine error", aiRes.status, detail);
    return NextResponse.json({ error: "Oracle unavailable" }, { status: publicStatus(aiRes.status) });
  }

  const data = (await aiRes.json()) as EngineFairValue;

  await prisma.assetMetadata.upsert({
    where: { contractAddress: cacheKey },
    create: {
      contractAddress: cacheKey,
      name: asset.name,
      symbol: asset.symbol,
      fairValue: data.predicted_price,
      fairValueCategory: data.category,
      fairValueStatus: data.status,
      fairValueRaw: JSON.stringify(data),
      fairValueAt: new Date(),
    },
    update: {
      fairValue: data.predicted_price,
      fairValueCategory: data.category,
      fairValueStatus: data.status,
      fairValueRaw: JSON.stringify(data),
      fairValueAt: new Date(),
    },
  });

  return NextResponse.json({
    ...toFairValueEstimate(data),
    generatedAt: new Date(),
    cached: false,
  });
}

export const dynamic = "force-dynamic";
