import { NextRequest, NextResponse } from 'next/server';
import { formatEther, parseEther } from 'viem';
import { prisma } from '@/lib/db';
import { normalizeAddress } from '@/lib/assetMetadata';

/** Public price history and lifetime volume for one asset, from verified trades. */
const MAX_POINTS = 2000;

export async function GET(_req: NextRequest, { params }: { params: Promise<{ address: string }> }) {
  const address = normalizeAddress((await params).address);
  if (!address) return NextResponse.json({ error: 'Invalid address' }, { status: 400 });

  const rows = await prisma.verifiedTrade.findMany({
    where: { contractAddress: address.toLowerCase(), action: { in: ['BUY', 'SELL'] } },
    orderBy: [{ blockNumber: 'asc' }, { logIndex: 'asc' }],
    select: { timestamp: true, priceAfter: true, usdcAmount: true },
  });

  return NextResponse.json({
    prices: rows.slice(-MAX_POINTS).map((r) => ({
      time: Math.floor(r.timestamp.getTime() / 1000),
      price: Number(r.priceAfter),
    })),
    volume: Number(formatEther(rows.reduce((sum, r) => sum + parseEther(r.usdcAmount), 0n))),
    count: rows.length,
  });
}

export const dynamic = 'force-dynamic';
