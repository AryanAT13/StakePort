'use client';

import Image from 'next/image';
import { useState } from 'react';
import { isCacheableImage } from '@/lib/ipfs';

const PLACEHOLDER = 'https://placehold.co/1200x900/0a0a0a/27272a?text=%E2%97%87';

/**
 * An asset photo that fills its parent (which must be `relative`).
 *
 * Tries our own resized and cached copy, then the original link, then a
 * placeholder. `sizes` is how wide the photo is drawn, as in the HTML attribute.
 */
export default function AssetImage({ src, alt, sizes, className = '' }: {
  src: string | undefined; alt: string; sizes: string; className?: string;
}) {
  const sources = [
    ...(src && isCacheableImage(src) ? [{ url: src, direct: false }] : []),
    ...(src ? [{ url: src, direct: true }] : []),
    { url: PLACEHOLDER, direct: true },
  ];
  // Failures belong to one photo: a new `src` starts from the top again.
  const [failed, setFailed] = useState({ src, count: 0 });
  const count = failed.src === src ? failed.count : 0;
  const { url, direct } = sources[Math.min(count, sources.length - 1)]!;

  return (
    <Image
      key={`${url}:${direct}`}
      src={url}
      alt={alt}
      fill
      sizes={sizes}
      unoptimized={direct}
      className={`object-cover ${className}`}
      onError={() => setFailed({ src, count: Math.min(count + 1, sources.length - 1) })}
    />
  );
}
