import { beforeEach, expect, test, vi } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { SiweMessage } from 'siwe';
import { ALICE, ALICE_SESSION, BOB, request } from './helpers';

const nonces = new Map<string, Date>();
const db = vi.hoisted(() => ({
  authNonce: { deleteMany: vi.fn(), create: vi.fn() },
  user: { upsert: vi.fn(), update: vi.fn() },
  rateLimit: { deleteMany: vi.fn() },
  $queryRaw: vi.fn(),
}));
const auth = vi.hoisted(() => ({ getSession: vi.fn(), signSession: vi.fn(), setSessionCookie: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/auth', () => auth);

import { requireUser } from '@/lib/apiGuard';
import { serverEnv } from '@/lib/env.server';
import { POST as verify } from '@/app/api/auth/verify/route';
import { PATCH as patchProfile } from '@/app/api/auth/profile/route';

const NONCE = 'abcdefgh12345678';
const account = privateKeyToAccount(generatePrivateKey());

async function signed(over: Partial<ConstructorParameters<typeof SiweMessage>[0] & object> = {}, signer = account) {
  const message = new SiweMessage({
    domain: 'stakeport.test', address: account.address, uri: 'https://stakeport.test',
    version: '1', chainId: 11155111, nonce: NONCE, ...over,
  }).prepareMessage();
  return { message, signature: await signer.signMessage({ message }) };
}

beforeEach(() => {
  nonces.clear();
  nonces.set(NONCE, new Date());
  // Same semantics as Postgres: delete matching rows, report how many.
  db.authNonce.deleteMany.mockImplementation(async ({ where }) => {
    const created = nonces.get(where.nonce);
    if (!created || created < where.createdAt.gte) return { count: 0 };
    nonces.delete(where.nonce);
    return { count: 1 };
  });
  const user = { id: 'u', walletAddress: ALICE, displayName: null, avatarUrl: 'https://x/a.png', interests: null, onboardedAt: null };
  db.user.upsert.mockResolvedValue(user);
  db.user.update.mockResolvedValue(user);
  db.$queryRaw.mockResolvedValue([{ count: 1 }]);
  // Always take the occasional counter sweep, and fail it: that must not matter.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  db.rateLimit.deleteMany.mockRejectedValue(new Error('sweep failed'));
  auth.getSession.mockResolvedValue(ALICE_SESSION);
  serverEnv.siweDomains = [];
});

test('a valid signature signs in', async () => {
  expect((await verify(request(await signed()))).status).toBe(200);
  expect(auth.signSession).toHaveBeenCalledWith({ sub: 'u', addr: account.address.toLowerCase() });
});

test('a message signed for another site is refused, and keeps the nonce', async () => {
  const res = await verify(request(await signed({ domain: 'evil.test', uri: 'https://evil.test' })));
  expect(res.status).toBe(401);
  expect(auth.setSessionCookie).not.toHaveBeenCalled();
  expect(nonces.has(NONCE)).toBe(true);
});

test('SIWE_DOMAINS overrides the Host header', async () => {
  serverEnv.siweDomains = ['real.test'];
  expect((await verify(request(await signed()))).status).toBe(401);
  expect((await verify(request(await signed({ domain: 'real.test' })))).status).toBe(200);
});

test.each([[9, 200], [11, 400]])('a nonce %i minutes old gives %i', async (minutes, status) => {
  nonces.set(NONCE, new Date(Date.now() - minutes * 60_000));
  expect((await verify(request(await signed()))).status).toBe(status);
});

test('a nonce works once', async () => {
  const body = await signed();
  expect((await verify(request(body))).status).toBe(200);
  expect((await verify(request(body))).status).toBe(400);
});

test("someone else's signature is refused", async () => {
  const body = await signed({}, privateKeyToAccount(generatePrivateKey()));
  expect((await verify(request(body))).status).toBe(401);
  expect(auth.setSessionCookie).not.toHaveBeenCalled();
});

test('an expired message is refused', async () => {
  const body = await signed({ expirationTime: new Date(Date.now() - 1000).toISOString() });
  expect((await verify(request(body))).status).toBe(401);
});

test('requireUser: signed out, other wallet, no wallet, over the limit, counter down', async () => {
  expect((await requireUser(request({}), 'upload')).session).toEqual(ALICE_SESSION);
  expect((await requireUser(request({}, { wallet: BOB }))).error?.status).toBe(403);
  expect((await requireUser(request({}, { wallet: null }))).error?.status).toBe(403);

  db.$queryRaw.mockResolvedValueOnce([{ count: 61 }]);
  expect((await requireUser(request({}), 'upload')).error?.status).toBe(429);
  db.$queryRaw.mockRejectedValueOnce(new Error('db down'));
  expect((await requireUser(request({}), 'upload')).error?.status).toBe(503);

  auth.getSession.mockResolvedValue(null);
  expect((await requireUser(request({}))).error?.status).toBe(401);
});

test('saving a profile without an avatar leaves the avatar alone', async () => {
  const save = async (body: object) => {
    await patchProfile(request(body, { method: 'PATCH' }));
    return db.user.update.mock.lastCall![0].data;
  };
  expect(await save({ displayName: 'Al', riskProfile: 'moderate' })).not.toHaveProperty('avatarUrl');
  expect(await save({ riskProfile: 'moderate' })).not.toHaveProperty('displayName');
  expect(await save({ avatarUrl: null })).toHaveProperty('avatarUrl', null);
  expect(await save({ avatarUrl: 'https://x/b.png' })).toHaveProperty('avatarUrl', 'https://x/b.png');
});
