'use client';

import { useQuery } from '@tanstack/react-query';

export const PLACEHOLDER = 'https://placehold.co/1200x900/0a0a0a/27272a?text=%E2%97%87';

/**
 * An asset's image URLs. `assetUrl` comes in three shapes: an IPFS JSON document
 * with an `images` list, a comma-joined list of URLs (old listings), or a single
 * image URL. Always returns at least a placeholder.
 */
async function resolveImages(assetUrl: string): Promise<string[]> {
  if (assetUrl.includes(',') || !assetUrl.startsWith('http')) {
    return assetUrl.split(',').map((s) => s.trim()).filter(Boolean);
  }
  const res = await fetch(assetUrl);
  if (!res.headers.get('content-type')?.includes('json')) return [assetUrl];
  const { images } = (await res.json()) as { images?: unknown };
  return Array.isArray(images) ? images.filter((i): i is string => typeof i === 'string') : [];
}

export function useAssetImages(assetUrl: string | undefined): string[] {
  const { data } = useQuery({
    queryKey: ['asset-images', assetUrl],
    queryFn: () => resolveImages(assetUrl!),
    enabled: !!assetUrl,
    staleTime: Infinity, // IPFS content never changes
  });
  return data?.length ? data : [PLACEHOLDER];
}
