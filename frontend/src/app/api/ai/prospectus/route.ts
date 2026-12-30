import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { callAiEngine, publicStatus } from "@/lib/aiEngine";
import { requireUser } from "@/lib/apiGuard";
import { normalizeAddress, resolveAsset } from "@/lib/assetMetadata";

/**
 * Generate (or fetch the cached) AI prospectus for an asset.
 *
 * Proxy contract:
 *   POST { address: 0x... }
 *   -> { prospectus, model, generatedAt, cached }
 *
 * Caching strategy:
 *   - The listing's name, image and description never change on-chain, so we
 *     cache forever. Anyone may read the cached copy. Generating one costs an
 *     LLM call, so that needs a signed-in user.
 *   - The first asset-detail page view triggers generation, so existing
 *     on-chain assets get backfilled lazily.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { address?: string } | null;
  const address = body?.address ? normalizeAddress(body.address) : null;
  if (!address) return NextResponse.json({ error: "Invalid address" }, { status: 400 });

  const cacheKey = address.toLowerCase();

  const cached = await prisma.assetMetadata.findUnique({ where: { contractAddress: cacheKey } });
  if (cached?.prospectus) {
    return NextResponse.json({
      prospectus: cached.prospectus,
      model: cached.prospectusModel,
      generatedAt: cached.prospectusAt,
      cached: true,
    });
  }

  const { error } = await requireUser(req, "prospectus");
  if (error) return error;

  const asset = await resolveAsset(address);
  if (!asset.images.length && !asset.description) {
    // Gemini can technically run on name alone but the output is dreadful
    // without the image. Bail loudly so the UI can show a "metadata missing"
    // hint rather than a hallucinated prospectus.
    return NextResponse.json({ error: "Asset has no image or description to appraise" }, { status: 422 });
  }

  // Talk to the Python microservice. We forward the resolved image URL
  // directly — keeps the Python side stateless.
  const aiRes = await callAiEngine(
    "/api/generate-desc",
    { name: asset.name, short_desc: asset.description ?? "", image_url: asset.images[0] ?? "" },
    req
  );

  if (!aiRes.ok) {
    const detail = await aiRes.text().catch(() => "");
    console.error("[ai/prospectus] engine error", aiRes.status, detail);
    return NextResponse.json({ error: "AI engine unavailable" }, { status: publicStatus(aiRes.status) });
  }
  const { description, model } = (await aiRes.json()) as { description: string; model: string };

  await prisma.assetMetadata.upsert({
    where: { contractAddress: cacheKey },
    create: {
      contractAddress: cacheKey,
      name: asset.name,
      symbol: asset.symbol,
      prospectus: description,
      prospectusModel: model,
      prospectusAt: new Date(),
    },
    update: {
      name: asset.name,
      symbol: asset.symbol,
      prospectus: description,
      prospectusModel: model,
      prospectusAt: new Date(),
    },
  });

  return NextResponse.json({
    prospectus: description,
    model,
    generatedAt: new Date(),
    cached: false,
  });
}

export const dynamic = "force-dynamic";
