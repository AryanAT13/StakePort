import { apiWrite } from './apiClient';

/**
 * Reports the user's trades to the server, which verifies each one on-chain.
 *
 * Hashes wait in localStorage until the server has a final answer. A closed tab,
 * an expired session or a slow RPC node therefore delays a trade's appearance in
 * charts and P&L, but doesn't lose it: SessionSync retries on the next visit.
 */

const STORAGE_KEY = 'stakeport.pendingTrades';
// A transaction still unknown to the chain after this long was dropped.
const MAX_AGE_MS = 7 * 86_400_000;
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000];

type Pending = { txHash: string; wallet: string; at: number };
/** 'done' = nothing left waiting. Anything else = still queued, and why. */
export type FlushResult = 'done' | 'signed_out' | 'wallet_mismatch' | 'waiting';

function load(): Pending[] {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((p) => Date.now() - p?.at < MAX_AGE_MS) : [];
  } catch {
    return [];
  }
}

function save(list: Pending[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Storage blocked or full. The trade can still be reported while this tab is open.
  }
}

/** Remember a trade. Call as soon as the hash exists, before it confirms. */
export function queueTrade(txHash: string, wallet: string) {
  const list = load();
  if (!list.some((p) => p.txHash === txHash)) {
    save([...list, { txHash, wallet: wallet.toLowerCase(), at: Date.now() }]);
  }
}

async function report(txHash: string, wallet: string): Promise<FlushResult> {
  let res: Response;
  try {
    res = await apiWrite('/api/trades', wallet, { txHash });
  } catch {
    return 'waiting'; // offline
  }
  if (res.status === 200) return 'done';
  const code = (await res.json().catch(() => null))?.code;
  if (code === 'signed_out' || code === 'wallet_mismatch') return code;
  // The server looked at it and it will never count: reverted, not a trade, not ours.
  if (res.status === 422 || res.status === 400 || code === 'wrong_wallet') return 'done';
  return 'waiting'; // 202 not visible yet, 429, 5xx
}

async function drain(wallet: string): Promise<FlushResult> {
  for (let attempt = 0; ; attempt++) {
    let result: FlushResult = 'done';
    for (const p of load().filter((p) => p.wallet === wallet)) {
      const outcome = await report(p.txHash, wallet);
      // Re-read before saving: another trade may have been queued meanwhile.
      if (outcome === 'done') save(load().filter((q) => q.txHash !== p.txHash));
      else result = outcome;
      if (outcome === 'signed_out' || outcome === 'wallet_mismatch') return outcome;
    }
    const delay = RETRY_DELAYS_MS[attempt];
    if (result === 'done' || delay === undefined) return result;
    await new Promise((r) => setTimeout(r, delay));
  }
}

let queue: Promise<unknown> = Promise.resolve();

/** Report everything this wallet has waiting. Calls run one after another. */
export function flushTrades(wallet: string): Promise<FlushResult> {
  const run = queue.then(() => drain(wallet.toLowerCase()));
  queue = run.catch(() => {});
  return run;
}
