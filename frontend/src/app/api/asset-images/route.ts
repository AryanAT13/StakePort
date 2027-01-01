import { NextRequest, NextResponse } from 'next/server';
import { imagesOf, isIpfsGatewayUrl } from '@/lib/ipfs';

/**
 * The photo links of one listing, from its IPFS metadata document.
 *
 * Browsers used to read that document from the public gateway, which refuses
 * visitors who make many requests at once, as the markets page does. IPFS content
 * never changes, so one good answer serves everybody: the CDN keeps the response,
 * and `force-cache` keeps the document (only if it was a 200) across deployments.
 */
const FOREVER = 'public, max-age=86400, s-maxage=31536000, immutable';

export async function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get('url') ?? '';
  if (!isIpfsGatewayUrl(url)) return NextResponse.json({ error: 'Not an IPFS gateway link' }, { status: 400 });

  try {
    const res = await fetch(url, { cache: 'force-cache', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`gateway answered ${res.status}`);
    // Old listings point straight at a photo.
    const isJson = res.headers.get('content-type')?.includes('json');
    const images = isJson ? imagesOf(await res.json()) : [url];
    if (!isJson) await res.body?.cancel();
    return NextResponse.json({ images }, { headers: { 'Cache-Control': FOREVER } });
  } catch (e) {
    console.warn('[asset-images]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'IPFS gateway unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
