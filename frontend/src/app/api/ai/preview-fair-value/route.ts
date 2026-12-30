import { NextRequest, NextResponse } from "next/server";
import { callAiEngine, publicStatus } from "@/lib/aiEngine";
import { getSession } from "@/lib/auth";
import { toFairValueEstimate, type EngineFairValue } from "@/lib/fairValue";

/**
 * Stateless fair-value preview for the create wizard. Same trade-off as
 * preview-prospectus — we deliberately skip DB caching because we have no
 * contract address yet. The first asset-detail view after creation
 * populates the long-lived cache.
 */
export async function POST(req: NextRequest) {
  // Costs a paid search / LLM call, so it needs a signed-in user. The create
  // wizard already requires one.
  if (!(await getSession())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => null)) as { name?: string } | null;
  if (!body?.name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }

  const aiRes = await callAiEngine("/api/fair-value", { name: body.name }, req);

  if (!aiRes.ok) {
    const detail = await aiRes.text().catch(() => "");
    console.error("[ai/preview-fair-value] engine error", aiRes.status, detail);
    return NextResponse.json({ error: "Oracle unavailable" }, { status: publicStatus(aiRes.status) });
  }

  return NextResponse.json(toFairValueEstimate((await aiRes.json()) as EngineFairValue));
}

export const dynamic = "force-dynamic";
