/** Rules for IPFS links, shared by the pages, the API routes and next.config.ts. */

/** Gateways whose photos next/image may fetch, resize and cache. */
export const IMAGE_HOSTS = ['gateway.pinata.cloud', 'ipfs.io', 'dweb.link'];

// `assetUrl` is written on-chain by whoever lists the asset, so our server must
// not fetch it blindly. Only IPFS gateways are allowed (the AI engine applies the
// same list to image URLs).
const GATEWAY_HOSTS = ['pinata.cloud', 'mypinata.cloud', 'ipfs.io', 'dweb.link'];

function parseHttps(raw: string): URL | null {
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  return url.protocol === 'https:' && url.port === '' ? url : null;
}

export function isIpfsGatewayUrl(raw: string): boolean {
  const url = parseHttps(raw);
  return !!url && GATEWAY_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
}

/** Whether next/image will accept this photo. Must match `images` in next.config.ts. */
export function isCacheableImage(raw: string): boolean {
  const url = parseHttps(raw);
  return !!url && IMAGE_HOSTS.includes(url.hostname) && url.pathname.startsWith('/ipfs/') && !url.search;
}

/** The photo links in a listing's metadata document. */
export function imagesOf(metadata: unknown): string[] {
  const images = (metadata as { images?: unknown } | null)?.images;
  return Array.isArray(images) ? images.filter((i): i is string => typeof i === 'string') : [];
}
