import { NextRequest, NextResponse } from 'next/server';
import { parseAbi, formatEther } from 'viem';
import { prisma } from '@/lib/db';
import { callAiEngine, publicStatus } from '@/lib/aiEngine';
import { requireUser } from '@/lib/apiGuard';
import { getPublicClient } from '@/lib/viemClient';
import { normalizeAddress } from '@/lib/assetMetadata';

/**
 * Risk Alignment bridge.
 *
 * Gathers the quantitative feature inputs for an asset (price history from
 * verified trades, pool liquidity, valuation) plus the cached metadata
 * (category, oracle fair value), forwards them to the Python quant engine
 * (`/api/risk-alignment`), and returns the factor model's tier + score + the
 * LLM-written one-liner.
 *
 * The risk profile comes from the request body (the client reads it from the
 * session). Sending a different one only changes the caller's own card.
 *
 * Caching: results are memoised per (asset, profile) for a few minutes. The
 * underlying price feed changes on every trade, but re-scoring + re-prompting
 * Gemini on every page render would be wasteful. A short TTL keeps the card
 * fresh without burning the LLM.
 */

const ASSET_ABI = parseAbi([
  'function valuation() view returns (uint256)',
  'function reserveUsdc() view returns (uint256)',
  'function getPrice() view returns (uint256)',
] as const);

type CacheEntry = { at: number; payload: unknown };
const cache = new Map<string, CacheEntry>();
const TTL_MS = 5 * 60_000;

export async function POST(req: NextRequest) {
  const { error } = await requireUser(req, 'risk');
  if (error) return error;

  const body = (await req.json().catch(() => null)) as {
    address?: string;
    profile?: string;
  } | null;

  const address = body?.address ? normalizeAddress(body.address) : null;
  if (!address) return NextResponse.json({ error: 'Invalid address' }, { status: 400 });

  // Profile comes from the request (the client reads it from the session
  // hook). We still validate it against the allowed set.
  const profile = ['conservative', 'moderate', 'aggressive'].includes(body?.profile ?? '')
    ? (body!.profile as string)
    : 'moderate';

  const cacheKey = `${address.toLowerCase()}:${profile}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json({ ...(hit.payload as object), cached: true });
  }

  try {
    const client = getPublicClient();

    // --- metadata (category, fair value, name) from the DB cache ---------
    const meta = await prisma.assetMetadata.findUnique({
      where: { contractAddress: address.toLowerCase() },
    });

    // --- on-chain: valuation + pool liquidity ----------------------------
    const [valuationRaw, liquidityRaw, priceRaw] = await Promise.all([
      client.readContract({ address, abi: ASSET_ABI, functionName: 'valuation' }),
      client.readContract({ address, abi: ASSET_ABI, functionName: 'reserveUsdc' }),
      client.readContract({ address, abi: ASSET_ABI, functionName: 'getPrice' }),
    ]);

    const valuation = parseFloat(formatEther(valuationRaw));
    const liquidityUsdc = parseFloat(formatEther(liquidityRaw));

    // --- price history from verified trades ------------------------------
    const trades = await prisma.verifiedTrade.findMany({
      where: { contractAddress: address.toLowerCase(), action: { in: ['BUY', 'SELL'] } },
      orderBy: [{ blockNumber: 'desc' }, { logIndex: 'desc' }],
      select: { priceAfter: true },
      take: 2000,
    });
    const history = trades.map((t) => Number(t.priceAfter)).reverse();
    // Trading always opens at valuation / 1000 shares.
    const priceHistory = [valuation / 1000, ...history];
    // If the live price has moved since our last record, a trade happened outside
    // the app. Include it so the score reflects the market as it is now.
    const spot = parseFloat(formatEther(priceRaw));
    if (spot > 0 && Math.abs(spot / priceHistory[priceHistory.length - 1]! - 1) > 1e-9) {
      priceHistory.push(spot);
    }

    // A weak estimate would add noise to the score, so only pass one worth trusting.
    const trusted = /^(High|Medium)/.test(meta?.fairValueStatus ?? '');

    // --- call the Python quant engine ------------------------------------
    const aiRes = await callAiEngine(
      '/api/risk-alignment',
      {
        name: meta?.name ?? 'this asset',
        category: meta?.fairValueCategory ?? 'GENERAL',
        valuation,
        fair_value: trusted ? meta!.fairValue : null,
        liquidity_usdc: liquidityUsdc,
        price_history: priceHistory,
        user_profile: profile,
      },
      req
    );

    if (!aiRes.ok) {
      const detail = await aiRes.text().catch(() => '');
      console.error('[risk-alignment] engine', aiRes.status, detail.slice(0, 200));
      return NextResponse.json({ error: 'Risk engine unavailable' }, { status: publicStatus(aiRes.status) });
    }

    const data = await aiRes.json();
    const payload = {
      riskScore: data.risk_score,
      riskTier: data.risk_tier,
      alignment: data.alignment, // 'high' | 'medium' | 'low'
      direction: data.alignment_direction, // 'riskier' | 'safer' | 'match'
      explanation: data.explanation,
      confidence: data.confidence, // share of the score backed by data, 0-1
      evidence: data.evidence, // 'cold_start' | 'developing' | 'established'
      factors: data.factors,
      features: data.features,
      profile,
    };

    // On a first visit the oracle may not have categorised the asset yet. Don't
    // pin that provisional score for the whole TTL.
    if (meta?.fairValueCategory) cache.set(cacheKey, { at: Date.now(), payload });
    return NextResponse.json({ ...payload, cached: false });
  } catch (e) {
    console.error('[risk-alignment]', e);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}

export const dynamic = 'force-dynamic';
