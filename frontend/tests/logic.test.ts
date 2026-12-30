import { beforeEach, describe, expect, test, vi } from 'vitest';
import { parseEvents, simplifyEvents } from '@/lib/polymarket';
import { buildPositions, claimedByAsset, costBasis, pnlHistory, type LedgerTrade } from '@/lib/portfolio';
import { buildPriceHistory } from '@/lib/priceHistory';
import { flushTrades, queueTrade } from '@/lib/recordTrade';
import { ALICE, BOB } from './helpers';

describe('Polymarket', () => {
  test.each([{ error: 'x' }, null, undefined, 'x', 5, [null, 1, { title: 1 }]])('bad data %j gives no events', (bad) => {
    expect(parseEvents(bad)).toEqual([]);
    expect(simplifyEvents(bad)).toEqual([]);
  });

  test('picks the leading answer and survives unreadable prices', () => {
    const markets = [
      { groupItemTitle: 'A', outcomePrices: '["0.2","0.8"]' },
      { groupItemTitle: 'B', outcomePrices: '["0.7","0.3"]' },
      { groupItemTitle: 'C', outcomePrices: 'not json' },
    ];
    const events = simplifyEvents([{ title: 'T', markets }, { title: 'empty', markets: [] }]);
    expect(events).toEqual([{ title: 'T', topAnswer: 'B', probability: 0.7 }]);
    expect(parseEvents(events)).toEqual(events);
  });
});

let block = 0;
const trade = (action: LedgerTrade['action'], tokens: number, usdc: number, price = 0): LedgerTrade => ({
  contractAddress: '0xA', action, tokenAmount: String(tokens), usdcAmount: String(usdc), priceAfter: String(price),
  timestamp: new Date(++block * 1000).toISOString(), blockNumber: block, logIndex: 0,
});

describe('portfolio', () => {
  test('average cost survives a partial sale and resets after selling out', () => {
    const buys = [trade('BUY', 10, 100), trade('BUY', 10, 300)];
    expect(buildPositions(buys)['0xa']).toEqual({ shares: 20, cost: 400 });
    const partial = [...buys, trade('SELL', 5, 999)];
    expect(buildPositions(partial)['0xa']).toEqual({ shares: 15, cost: 300 });
    const reentry = [...partial, trade('SELL', 15, 1), trade('BUY', 1, 50)];
    // Input order must not matter: the API returns newest first.
    expect(buildPositions([...reentry].reverse())['0xa']).toEqual({ shares: 1, cost: 50 });
  });

  test('founder shares are costed at launch price, bought shares at what was paid', () => {
    expect(costBasis(500, undefined, 50)).toBe(25_000);
    expect(costBasis(510, { shares: 10, cost: 900 }, 50)).toBe(25_900);
    expect(costBasis(10, { shares: 10, cost: 900 }, null)).toBe(900);
    expect(costBasis(10, undefined, null)).toBeNull();
  });

  test('P&L history ends at live prices and settles to realised profit after a claim', () => {
    const buy = trade('BUY', 10, 100, 11);
    expect(pnlHistory([buy], {}).at(-1)).toMatchObject({ value: 110, pnl: 10 });
    expect(pnlHistory([buy], { '0xa': 20 }).at(-1)).toMatchObject({ value: 200, pnl: 100 });
    const claim = trade('CASHOUT', 10, 250, 25);
    expect(pnlHistory([buy, claim], {}).at(-1)).toMatchObject({ value: 0, pnl: 150 });
    expect(claimedByAsset([buy, claim])).toEqual({ '0xa': 250 });
  });

  test('selling founder shares is not counted as trading profit', () => {
    expect(pnlHistory([trade('SELL', 10, 500, 50)], {}).at(-1)).toMatchObject({ value: 0, pnl: 0 });
  });
});

describe('price history', () => {
  const opening = { time: 100, price: 50 };

  test('no trades means no chart, never an invented line', () => {
    expect(buildPriceHistory([], opening, { time: 200, price: 50 })).toEqual([]);
    expect(buildPriceHistory([], null, null)).toEqual([]);
  });

  test('starts at the opening price and keeps times strictly increasing', () => {
    const points = buildPriceHistory([{ time: 110, price: 51 }, { time: 110, price: 52 }], opening, { time: 200, price: 52 });
    expect(points).toEqual([{ time: 100, value: 50 }, { time: 110, value: 51 }, { time: 111, value: 52 }]);
  });

  test('shows a live price that our records do not explain', () => {
    expect(buildPriceHistory([], opening, { time: 200, price: 60 }).at(-1)).toEqual({ time: 200, value: 60 });
    // After a buyout the pool price is 0. That is not a crash in value.
    expect(buildPriceHistory([{ time: 110, price: 51 }], opening, { time: 200, price: 0 })).toHaveLength(2);
  });
});

describe('trade queue', () => {
  const api = vi.fn();
  const reply = (status: number, code?: string) => Response.json({ code }, { status });
  const waiting = () => JSON.parse(localStorage.getItem('stakeport.pendingTrades') ?? '[]').length;

  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    vi.stubGlobal('fetch', api);
    vi.useFakeTimers();
    queueTrade('0x1', ALICE);
  });

  async function flush(wallet = ALICE) {
    const result = flushTrades(wallet);
    await vi.runAllTimersAsync();
    return result;
  }

  test('sends only the hash, once, and forgets it when stored', async () => {
    queueTrade('0x1', ALICE);
    api.mockResolvedValue(reply(200));
    expect(await flush()).toBe('done');
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0]![1].body).toBe('{"txHash":"0x1"}');
    expect(waiting()).toBe(0);
  });

  test('retries while the server cannot see the transaction yet', async () => {
    api.mockResolvedValueOnce(reply(202, 'pending')).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(reply(200));
    expect(await flush()).toBe('done');
    expect(api).toHaveBeenCalledTimes(3);
  });

  test.each([[401, 'signed_out', 'signed_out', 1], [403, 'wallet_mismatch', 'wallet_mismatch', 1],
    [503, 'rpc', 'waiting', 1], [422, 'no_trade', 'done', 0], [403, 'wrong_wallet', 'done', 0]])(
    '%i %s -> %s, %i left waiting', async (status, code, result, left) => {
      api.mockImplementation(async () => reply(status, code));
      expect(await flush()).toBe(result);
      expect(waiting()).toBe(left);
    });

  test("leaves another wallet's trades alone", async () => {
    expect(await flush(BOB)).toBe('done');
    expect(api).not.toHaveBeenCalled();
    expect(waiting()).toBe(1);
  });
});
