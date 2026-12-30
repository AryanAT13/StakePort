import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/apiGuard';
import { serverEnv } from '@/lib/env.server';

/**
 * Pin one file to IPFS: a listing photo, or the listing's metadata JSON.
 *
 * Pinning uses our paid Pinata account, so it needs a signed-in user, is
 * rate-limited, and only accepts the two kinds of file a listing consists of.
 */

// Vercel rejects request bodies over 4.5 MB before they reach this code.
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024;

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

/** Judged by content, because the type a browser sends is only a claim. */
function imageType(b: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (ascii(1, 4) === 'PNG') return 'image/png';
  if (ascii(0, 4) === 'GIF8') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 12) === 'ftypavif') return 'image/avif';
  return null;
}

function isJsonObject(b: Uint8Array): boolean {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b));
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  const { error } = await requireUser(req, 'upload');
  if (error) return error;

  const file = (await req.formData().catch(() => null))?.get('file');
  if (!(file instanceof File) || file.size === 0) return fail(400, 'No file received.');
  if (file.size > MAX_IMAGE_BYTES) return fail(413, 'Each file must be 4 MB or smaller.');

  const bytes = new Uint8Array(await file.arrayBuffer());
  let type = imageType(bytes);
  if (!type && bytes.length <= MAX_JSON_BYTES && isJsonObject(bytes)) type = 'application/json';
  if (!type) return fail(415, 'Use a JPEG, PNG, WebP, GIF or AVIF image.');

  // Built from scratch, so callers can't pass extra options to our Pinata account.
  const form = new FormData();
  form.append('file', new File([bytes], type === 'application/json' ? 'metadata.json' : 'image', { type }));

  try {
    const res = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
      method: 'POST',
      headers: { Authorization: `Bearer ${serverEnv.pinataJwt}` },
      body: form,
      signal: AbortSignal.timeout(50_000),
    });
    const data = (await res.json().catch(() => null)) as { IpfsHash?: unknown } | null;
    // A listing stores this link on-chain for good, so never pass on a missing hash.
    if (!res.ok || typeof data?.IpfsHash !== 'string' || !data.IpfsHash) {
      console.error('[upload] Pinata refused the file: HTTP', res.status);
      return fail(502, 'The file could not be saved to IPFS. Try again.');
    }
    return NextResponse.json({ ipfsHash: data.IpfsHash });
  } catch (e) {
    console.error('[upload] Pinata unreachable:', e instanceof Error ? e.name : e);
    return fail(502, 'The file could not be saved to IPFS. Try again.');
  }
}

export const dynamic = 'force-dynamic';
