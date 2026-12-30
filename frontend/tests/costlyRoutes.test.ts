import { beforeEach, expect, test, vi } from 'vitest';
import { ALICE_SESSION, request } from './helpers';

const db = vi.hoisted(() => ({
  assetMetadata: { findUnique: vi.fn(), upsert: vi.fn() },
  rateLimit: { deleteMany: vi.fn() },
  $queryRaw: vi.fn(),
}));
const getSession = vi.hoisted(() => vi.fn());
const callAiEngine = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('@/lib/auth', () => ({ getSession }));
vi.mock('@/lib/aiEngine', () => ({ callAiEngine, publicStatus: () => 502 }));
vi.mock('@/lib/assetMetadata', () => ({
  normalizeAddress: (a: string) => a,
  resolveAsset: async () => ({ name: 'Watch', symbol: 'W', images: ['https://ipfs.io/x'], description: 'd' }),
}));

import { POST as upload } from '@/app/api/upload/route';
import { POST as fairValue } from '@/app/api/ai/fair-value/route';
import { POST as prospectus } from '@/app/api/ai/prospectus/route';
import { POST as previewFairValue } from '@/app/api/ai/preview-fair-value/route';
import { POST as previewProspectus } from '@/app/api/ai/preview-prospectus/route';
import { POST as risk } from '@/app/api/ai/risk-alignment/route';

const pinata = vi.fn();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function form(content: BlobPart, type = 'image/png', extra: Record<string, string> = {}) {
  const fd = new FormData();
  fd.append('file', new File([content], 'x', { type }));
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  return request(fd);
}

beforeEach(() => {
  vi.stubGlobal('fetch', pinata);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  pinata.mockImplementation(async () => Response.json({ IpfsHash: 'Qm123' }));
  db.$queryRaw.mockResolvedValue([{ count: 1 }]);
  // Always take the occasional counter sweep, and fail it: that must not matter.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  db.rateLimit.deleteMany.mockRejectedValue(new Error('sweep failed'));
  getSession.mockResolvedValue(ALICE_SESSION);
});

test('upload pins an image, or a metadata object', async () => {
  expect(await (await upload(form(PNG))).json()).toEqual({ ipfsHash: 'Qm123' });
  expect((await upload(form('{"name":"x"}', 'application/json'))).status).toBe(200);
});

test.each([
  ['no hash in a 200', () => Response.json({})],
  ['bad credentials', () => Response.json({ error: 'x' }, { status: 401 })],
  ['an HTML error page', () => new Response('<html>', { status: 200 })],
])('upload never reports success on %s', async (_, reply) => {
  pinata.mockResolvedValue(reply());
  const res = await upload(form(PNG));
  expect(res.status).toBe(502);
  expect(await res.json()).not.toHaveProperty('ipfsHash');
});

test('upload survives Pinata being unreachable', async () => {
  pinata.mockRejectedValue(new Error('down'));
  expect((await upload(form(PNG))).status).toBe(502);
});

test('upload judges content, not the claimed type, and caps size', async () => {
  expect((await upload(form('<script>alert(1)</script>'))).status).toBe(415);
  expect((await upload(form('[1,2]', 'application/json'))).status).toBe(415);
  expect((await upload(form(new Uint8Array(4 * 1024 * 1024 + 1)))).status).toBe(413);
  expect((await upload(request(new FormData()))).status).toBe(400);
  expect(pinata).not.toHaveBeenCalled();
});

test('upload forwards nothing but the file', async () => {
  await upload(form(PNG, 'image/png', { pinataOptions: '{"groupId":"x"}' }));
  expect([...pinata.mock.calls[0]![1].body.keys()]).toEqual(['file']);
});

const routes = { upload: () => upload(form(PNG)), prospectus: () => prospectus(request({ address: '0x1' })),
  fairValue: () => fairValue(request({ address: '0x1' })), risk: () => risk(request({ address: '0x1' })),
  previewFairValue: () => previewFairValue(request({ name: 'x' })),
  previewProspectus: () => previewProspectus(request({ name: 'x', imageUrl: 'y' })) };

test.each(Object.entries(routes))('%s spends nothing when signed out or over the limit', async (_, call) => {
  getSession.mockResolvedValue(null);
  expect((await call()).status).toBe(401);
  getSession.mockResolvedValue(ALICE_SESSION);
  db.$queryRaw.mockResolvedValue([{ count: 1_000 }]);
  expect((await call()).status).toBe(429);
  expect(pinata).not.toHaveBeenCalled();
  expect(callAiEngine).not.toHaveBeenCalled();
});

test('anyone may read cached AI results, and "force" cannot bypass the cache', async () => {
  getSession.mockResolvedValue(null);
  const row = { prospectus: 'text', fairValue: 100, fairValueStatus: 'High Confidence', fairValueAt: new Date() };
  db.assetMetadata.findUnique.mockResolvedValue(row);
  for (const route of [prospectus, fairValue]) {
    const res = await route(request({ address: '0x1', force: true }));
    expect([res.status, (await res.json()).cached]).toEqual([200, true]);
  }

  db.assetMetadata.findUnique.mockResolvedValue({ ...row, fairValueAt: new Date(0) });
  expect(await (await fairValue(request({ address: '0x1' }))).json()).toMatchObject({ fairValue: 100, stale: true });
  expect(callAiEngine).not.toHaveBeenCalled();
});
