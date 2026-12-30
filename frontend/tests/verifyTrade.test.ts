import { beforeEach, expect, test, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, parseEther as E, zeroAddress, type Hash } from 'viem';
import { REAL_WORLD_ASSET_ABI as ABI } from '@/constants/contracts';
import { ALICE, ALICE_SESSION, BOB, request } from './helpers';

const chain = vi.hoisted(() => ({
  getTransactionReceipt: vi.fn(), getBlock: vi.fn(), readContract: vi.fn(),
}));
const db = vi.hoisted(() => ({
  verifiedTrade: { createMany: vi.fn() }, $queryRaw: vi.fn(), rateLimit: { deleteMany: vi.fn() },
}));
const getSession = vi.hoisted(() => vi.fn());
vi.mock('@/lib/viemClient', () => ({ getPublicClient: () => chain }));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/auth', () => ({ getSession }));

import { parseTxHash, verifyTrade } from '@/lib/verifyTrade';
import { POST } from '@/app/api/trades/route';

const ASSET = '0x00000000000000000000000000000000000a55e7';
const IMPOSTOR = '0x00000000000000000000000000000000000fa4e0';
const HASH = `0x${'ab'.repeat(32)}` as Hash;

const traded = (user: string, action: string, amountIn: bigint, amountOut: bigint, price: bigint, address = ASSET, logIndex = 0) => ({
  address, logIndex,
  topics: encodeEventTopics({ abi: ABI, eventName: 'Traded', args: { user: user as Hash } }),
  data: encodeAbiParameters(
    [{ type: 'string' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    [action, amountIn, amountOut, price]
  ),
});
const cashedOut = (holder: string, amount: bigint, logIndex: number) => ({
  address: ASSET, logIndex,
  topics: encodeEventTopics({ abi: ABI, eventName: 'CashedOut', args: { tokenHolder: holder as Hash } }),
  data: encodeAbiParameters([{ type: 'uint256' }], [amount]),
});
const burn = (from: string, value: bigint) => ({
  address: ASSET, logIndex: 0,
  topics: encodeEventTopics({ abi: ABI, eventName: 'Transfer', args: { from: from as Hash, to: zeroAddress } }),
  data: encodeAbiParameters([{ type: 'uint256' }], [value]),
});
const receipt = (logs: unknown[], status = 'success') =>
  chain.getTransactionReceipt.mockResolvedValue({ status, blockNumber: 42n, logs });

beforeEach(() => {
  chain.getBlock.mockResolvedValue({ timestamp: 1_700_000_000n });
  chain.readContract.mockImplementation(async ({ functionName }) =>
    functionName === 'getDeployedAssets' ? [ASSET] : E('125')
  );
  db.$queryRaw.mockResolvedValue([{ count: 1 }]);
  // Always take the occasional counter sweep, and fail it: that must not matter.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  db.rateLimit.deleteMany.mockRejectedValue(new Error('sweep failed'));
  getSession.mockResolvedValue(ALICE_SESSION);
});

test('a buy is read from the event, with block time', async () => {
  receipt([traded(ALICE, 'BUY', E('100'), E('1.5'), E('51'))]);
  expect(await verifyTrade(HASH, ALICE)).toEqual({
    ok: true,
    trades: [{
      txHash: HASH, logIndex: 0, walletAddress: ALICE, contractAddress: ASSET, action: 'BUY',
      tokenAmount: '1.5', usdcAmount: '100', priceAfter: '51', blockNumber: 42,
      timestamp: new Date(1_700_000_000_000),
    }],
  });
});

test('a sell swaps which side is shares and which is USDC', async () => {
  receipt([traded(ALICE, 'SELL', E('2'), E('90'), E('49'))]);
  const r = await verifyTrade(HASH, ALICE);
  expect(r.ok && r.trades[0]).toMatchObject({ action: 'SELL', tokenAmount: '2', usdcAmount: '90' });
});

test('an identical event from a contract our factory did not deploy is ignored', async () => {
  receipt([traded(ALICE, 'BUY', E('1'), E('999999'), E('1'), IMPOSTOR)]);
  expect(await verifyTrade(HASH, ALICE)).toEqual({ ok: false, reason: 'no_trade' });
});

test("someone else's trade is refused", async () => {
  receipt([traded(BOB, 'BUY', E('100'), E('1'), E('51'))]);
  expect(await verifyTrade(HASH, ALICE)).toEqual({ ok: false, reason: 'wrong_wallet' });
});

test('a reverted transaction is refused', async () => {
  receipt([], 'reverted');
  expect(await verifyTrade(HASH, ALICE)).toEqual({ ok: false, reason: 'reverted' });
});

test('an unknown hash is pending, but an RPC failure is an error', async () => {
  chain.getTransactionReceipt.mockRejectedValueOnce(Object.assign(new Error(), { name: 'TransactionReceiptNotFoundError' }));
  expect(await verifyTrade(HASH, ALICE)).toEqual({ ok: false, reason: 'pending' });
  chain.getTransactionReceipt.mockRejectedValueOnce(new Error('rate limited'));
  await expect(verifyTrade(HASH, ALICE)).rejects.toThrow();
});

test('every trade in a batched transaction is kept', async () => {
  receipt([traded(ALICE, 'BUY', E('1'), E('1'), E('1'), ASSET, 3), traded(ALICE, 'BUY', E('2'), E('2'), E('2'), ASSET, 7)]);
  const r = await verifyTrade(HASH, ALICE);
  expect(r.ok && r.trades.map((t) => t.logIndex)).toEqual([3, 7]);
});

test('a cash-out records the shares burned and the payout per share', async () => {
  receipt([burn(ALICE, E('4')), cashedOut(ALICE, E('500'), 2)]);
  const r = await verifyTrade(HASH, ALICE);
  expect(r.ok && r.trades).toMatchObject([
    { action: 'CASHOUT', tokenAmount: '4', usdcAmount: '500', priceAfter: '125' },
  ]);
});

test.each(['', '0x12', 'ab'.repeat(33), `0x${'zz'.repeat(32)}`, 5, null, { a: 1 }])('rejects hash %j', (h) => {
  expect(parseTxHash(h)).toBeNull();
});

test('POST /api/trades stores chain values and ignores amounts in the body', async () => {
  receipt([traded(ALICE, 'BUY', E('100'), E('1.5'), E('51'))]);
  const res = await POST(request({ txHash: HASH, tokenAmount: '1000000', usdcAmount: '0', priceAfter: '9' }));
  expect(res.status).toBe(200);
  const { data, skipDuplicates } = db.verifiedTrade.createMany.mock.calls[0]![0];
  expect(data).toMatchObject([{ tokenAmount: '1.5', usdcAmount: '100', priceAfter: '51' }]);
  expect(skipDuplicates).toBe(true);
});

test.each([
  ['pending', () => chain.getTransactionReceipt.mockRejectedValue(Object.assign(new Error(), { name: 'TransactionReceiptNotFoundError' })), 202],
  ['no trade', () => receipt([]), 422],
  ['other wallet', () => receipt([traded(BOB, 'BUY', 1n, 1n, 1n)]), 403],
  ['RPC down', () => chain.getTransactionReceipt.mockRejectedValue(new Error()), 503],
])('POST /api/trades stores nothing: %s', async (_, arrange, status) => {
  arrange();
  expect((await POST(request({ txHash: HASH }))).status).toBe(status);
  expect(db.verifiedTrade.createMany).not.toHaveBeenCalled();
});
