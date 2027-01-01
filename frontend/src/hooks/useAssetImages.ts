'use client';

import { useQuery } from '@tanstack/react-query';
import { imagesOf, isIpfsGatewayUrl } from '@/lib/ipfs';

/**
 * An asset's image URLs. `assetUrl` comes in three shapes: an IPFS JSON document
 * with an `images` list, a comma-joined list of URLs (old listings), or a single
 * image URL.
 */
export async function resolveImages(assetUrl: string): Promise<string[]> {
  if (assetUrl.includes(',') || !assetUrl.startsWith('http')) {
    return assetUrl.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (isIpfsGatewayUrl(assetUrl)) {
    // Our cached copy first. If it fails, ask the gateway directly.
    const cached = await fetch(`/api/asset-images?url=${encodeURIComponent(assetUrl)}`).catch(() => null);
    if (cached?.ok) return imagesOf(await cached.json());
  }
  const res = await fetch(assetUrl);
  // An error page is not a photo. Throwing makes React Query try again.
  if (!res.ok) throw new Error(`Metadata unavailable: HTTP ${res.status}`);
  if (!res.headers.get('content-type')?.includes('json')) return [assetUrl];
  return imagesOf(await res.json());
}

/** Empty while loading, and when the asset has no photo. */
export function useAssetImages(assetUrl: string | undefined): string[] {
  const { data } = useQuery({
    queryKey: ['asset-images', assetUrl],
    queryFn: () => resolveImages(assetUrl!),
    enabled: !!assetUrl,
    staleTime: Infinity, // IPFS content never changes
    retry: 3,
  });
  return data ?? [];
}
