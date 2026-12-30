import { NextResponse } from 'next/server';
import { REAL_WORLD_ASSET_ABI } from '@/constants/contracts';
import { prisma } from '@/lib/db';
import { getPublicClient } from '@/lib/viemClient';

/** Public platform-wide activity feed: the latest verified trades. */

// assetName never changes, so each name is read from the chain once per instance.
const names = new Map<string, string>();

async function assetName(address: string): Promise<string> {
  const known = names.get(address);
  if (known) return known;
  try {
    const name = await getPublicClient().readContract({
      address: address as `0x${string}`,
      abi: REAL_WORLD_ASSET_ABI,
      functionName: 'assetName',
    });
    names.set(address, name);
    return name;
  } catch {
    return `${address.slice(0, 6)}…${address.slice(-4)}`;
  }
}

export async function GET() {
  const rows = await prisma.verifiedTrade.findMany({
    where: { action: { in: ['BUY', 'SELL'] } },
    orderBy: [{ blockNumber: 'desc' }, { logIndex: 'desc' }],
    take: 5,
  });
  const trades = await Promise.all(
    rows.map(async (r) => ({
      txHash: r.txHash,
      logIndex: r.logIndex,
      action: r.action,
      tokenAmount: r.tokenAmount,
      price: r.priceAfter,
      timestamp: r.timestamp,
      assetName: await assetName(r.contractAddress),
    }))
  );
  return NextResponse.json({ trades });
}

export const dynamic = 'force-dynamic';
