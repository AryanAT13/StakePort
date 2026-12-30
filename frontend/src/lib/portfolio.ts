/**
 * Portfolio maths, kept free of React so it can be tested directly.
 * Input is always our verified trade records plus live on-chain numbers.
 */

export type LedgerTrade = {
  contractAddress: string;
  action: 'BUY' | 'SELL' | 'CASHOUT';
  tokenAmount: string;
  usdcAmount: string;
  priceAfter: string;
  timestamp: string;
  blockNumber: number;
  logIndex: number;
};

/** Shares bought through the market and still held, and what they cost. */
export type Position = { shares: number; cost: number };

const oldestFirst = (trades: LedgerTrade[]) =>
  [...trades].sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);

/**
 * Average-cost accounting: a sale removes shares at the average paid so far, and
 * leaves that average unchanged. Selling out resets it.
 */
export function buildPositions(trades: LedgerTrade[]): Record<string, Position> {
  const positions: Record<string, Position> = {};
  for (const t of oldestFirst(trades)) {
    const p = (positions[t.contractAddress.toLowerCase()] ??= { shares: 0, cost: 0 });
    if (t.action === 'BUY') {
      p.shares += Number(t.tokenAmount);
      p.cost += Number(t.usdcAmount);
    } else {
      // Selling more than was bought means founder shares were sold too.
      const kept = t.action === 'CASHOUT' ? 0 : Math.max(0, p.shares - Number(t.tokenAmount));
      p.cost = p.shares > 0 ? (p.cost * kept) / p.shares : 0;
      p.shares = kept;
    }
  }
  return positions;
}

/**
 * What the wallet paid for the shares it holds now, or null if we can't know.
 * Founders got their first shares at valuation / 1000 each, so any shares beyond
 * the ones they bought are costed at that price.
 */
export function costBasis(
  balance: number,
  position: Position | undefined,
  founderPrice: number | null
): number | null {
  const bought = position && position.shares > 0 ? position : null;
  if (founderPrice !== null) {
    if (!bought) return balance * founderPrice;
    const tracked = Math.min(balance, bought.shares);
    return (bought.cost / bought.shares) * tracked + founderPrice * (balance - tracked);
  }
  return bought ? (bought.cost / bought.shares) * balance : null;
}

/** USDC already claimed from settled buyouts, per asset. */
export function claimedByAsset(trades: LedgerTrade[]): Record<string, number> {
  const claimed: Record<string, number> = {};
  for (const t of trades) {
    if (t.action !== 'CASHOUT') continue;
    const k = t.contractAddress.toLowerCase();
    claimed[k] = (claimed[k] ?? 0) + Number(t.usdcAmount);
  }
  return claimed;
}

export type PnlPoint = { t: number; value: number; pnl: number };

/**
 * P&L of market-bought shares after each trade, ending with one point at today's
 * prices. There is no price feed between trades, so it is a sketch, not a ledger.
 */
export function pnlHistory(trades: LedgerTrade[], livePrices: Record<string, number>): PnlPoint[] {
  const shares: Record<string, number> = {};
  const price: Record<string, number> = {};
  let spent = 0;
  const points: PnlPoint[] = [];
  const snapshot = (t: number) => {
    const value = Object.keys(shares).reduce((sum, k) => sum + shares[k]! * (price[k] ?? 0), 0);
    points.push({ t, value, pnl: value - spent });
  };

  for (const t of oldestFirst(trades)) {
    const k = t.contractAddress.toLowerCase();
    const tokens = Number(t.tokenAmount);
    const held = shares[k] ?? 0;
    price[k] = Number(t.priceAfter);
    if (t.action === 'BUY') {
      shares[k] = held + tokens;
      spent += Number(t.usdcAmount);
    } else {
      // Only bought shares count here, so leave out proceeds from founder shares.
      const bought = Math.min(held, tokens);
      shares[k] = held - bought;
      spent -= t.action === 'CASHOUT' ? bought * price[k] : (Number(t.usdcAmount) * bought) / tokens;
    }
    snapshot(new Date(t.timestamp).getTime());
  }

  if (points.length > 0) {
    for (const [k, p] of Object.entries(livePrices)) if (k in shares) price[k] = p;
    snapshot(points[points.length - 1]!.t + 1);
  }
  return points;
}
