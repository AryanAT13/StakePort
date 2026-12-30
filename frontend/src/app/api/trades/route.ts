import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getSession } from '@/lib/auth';
import { requireUser } from '@/lib/apiGuard';
import { parseTxHash, verifyTrade } from '@/lib/verifyTrade';

/**
 *   POST { txHash }  Record the caller's trade. Nothing else in the body is read:
 *                    amounts and prices come from the receipt on-chain.
 *   GET              The signed-in wallet's verified trades, newest first.
 */

const REFUSALS = {
  pending: [202, 'Not confirmed on our node yet. Try again shortly.'],
  reverted: [422, 'That transaction reverted.'],
  no_trade: [422, 'That transaction contains no StakePort trade.'],
  wrong_wallet: [403, 'That trade belongs to another wallet.'],
} as const;

export async function POST(req: NextRequest) {
  const { session, error } = await requireUser(req, 'trades');
  if (error) return error;

  const body = (await req.json().catch(() => null)) as { txHash?: unknown } | null;
  const txHash = parseTxHash(body?.txHash);
  if (!txHash) return NextResponse.json({ error: 'Invalid txHash', code: 'bad_hash' }, { status: 400 });

  let result;
  try {
    result = await verifyTrade(txHash, session.addr);
  } catch (e) {
    console.error('[trades] could not verify', txHash, e instanceof Error ? e.name : e);
    return NextResponse.json({ error: 'Chain unavailable', code: 'rpc' }, { status: 503 });
  }
  if (!result.ok) {
    const [status, message] = REFUSALS[result.reason];
    return NextResponse.json({ error: message, code: result.reason }, { status });
  }

  // Mined events never change, so repeats are simply skipped.
  await prisma.verifiedTrade.createMany({ data: result.trades, skipDuplicates: true });
  return NextResponse.json({ trades: result.trades });
}

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ trades: [] });

  const trades = await prisma.verifiedTrade.findMany({
    where: { walletAddress: session.addr },
    orderBy: [{ blockNumber: 'desc' }, { logIndex: 'desc' }],
    take: 5000, // cost basis needs the whole history, so cap only runaway cases
  });
  return NextResponse.json({ trades });
}

export const dynamic = 'force-dynamic';
