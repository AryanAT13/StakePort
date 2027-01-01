import { beforeEach, expect, test, vi } from 'vitest';
import { NextRequest } from 'next/server';
import nextConfig from '../next.config';
import { GET } from '@/app/api/asset-images/route';
import { resolveImages } from '@/hooks/useAssetImages';
import { IMAGE_HOSTS, isCacheableImage, isIpfsGatewayUrl } from '@/lib/ipfs';

const META = 'https://gateway.pinata.cloud/ipfs/QmMeta';
const PHOTO = 'https://gateway.pinata.cloud/ipfs/QmPhoto';
const net = vi.fn();
const busy = () => new Response('<html>slow down</html>', { status: 429, headers: { 'content-type': 'text/html' } });
const get = (url: string) => GET(new NextRequest(`http://localhost/api/asset-images?url=${encodeURIComponent(url)}`));

beforeEach(() => {
  vi.stubGlobal('fetch', net);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

test('the route returns the photo links and lets them be cached', async () => {
  net.mockResolvedValue(Response.json({ name: 'x', images: [PHOTO, 7] }));
  const res = await get(META);
  expect(await res.json()).toEqual({ images: [PHOTO] });
  expect(res.headers.get('cache-control')).toContain('s-maxage=31536000');
});

test('the route treats a link straight to a photo as that photo', async () => {
  net.mockResolvedValue(new Response('jpeg', { headers: { 'content-type': 'image/jpeg' } }));
  expect(await (await get(PHOTO)).json()).toEqual({ images: [PHOTO] });
});

test('a gateway failure is reported and never cached', async () => {
  for (const fail of [async () => busy(), async () => { throw new Error('timeout'); }]) {
    net.mockImplementation(fail);
    const res = await get(META);
    expect(res.status).toBe(502);
    expect(res.headers.get('cache-control')).toBe('no-store');
  }
});

test('the route fetches nothing but IPFS gateway links', async () => {
  for (const url of ['', 'http://gateway.pinata.cloud/ipfs/x', 'https://169.254.169.254/', 'https://pinata.cloud.evil.com/x', 'https://ipfs.io:8443/x']) {
    expect((await get(url)).status).toBe(400);
  }
  expect(net).not.toHaveBeenCalled();
});

test('the page falls back to the gateway, and an error page is not taken for a photo', async () => {
  net.mockResolvedValueOnce(new Response('', { status: 502 })).mockResolvedValueOnce(Response.json({ images: [PHOTO] }));
  expect(await resolveImages(META)).toEqual([PHOTO]);

  net.mockResolvedValueOnce(new Response('', { status: 502 })).mockResolvedValueOnce(busy());
  await expect(resolveImages(META)).rejects.toThrow('429');
});

test('old comma-joined listings need no request', async () => {
  expect(await resolveImages('https://a.com/1.png, https://a.com/2.png')).toEqual(['https://a.com/1.png', 'https://a.com/2.png']);
  expect(net).not.toHaveBeenCalled();
});

test('only photos that next/image accepts are sent through it', () => {
  expect(isCacheableImage(PHOTO)).toBe(true);
  for (const url of ['https://example.com/ipfs/x', 'http://ipfs.io/ipfs/x', 'https://ipfs.io/other', `${PHOTO}?w=1`, 'nonsense']) {
    expect(isCacheableImage(url)).toBe(false);
  }
  expect(nextConfig.images?.remotePatterns?.map((p) => p.hostname)).toEqual(IMAGE_HOSTS);
  expect(IMAGE_HOSTS.every((h) => isIpfsGatewayUrl(`https://${h}/ipfs/x`))).toBe(true);
});
