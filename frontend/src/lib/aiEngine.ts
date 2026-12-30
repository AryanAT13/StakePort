import 'server-only';
import { createHmac } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { serverEnv } from './env.server';

/**
 * The only way server routes talk to the Python AI engine.
 *
 * Adds the shared secret the engine requires, plus an opaque per-visitor id so
 * the engine can rate-limit individuals (it only ever sees Vercel's IPs).
 */

// Render's free tier can take ~50s to wake before it starts on the request.
const TIMEOUT_MS = 100_000;

/** Never throws: network errors and timeouts come back as a 503 response. */
export async function callAiEngine(
  path: '/api/generate-desc' | '/api/fair-value' | '/api/risk-alignment',
  body: unknown,
  req: NextRequest
): Promise<Response> {
  const key = serverEnv.internalApiKey;
  if (!key) {
    console.error('[ai-engine] INTERNAL_API_KEY is not set, so the engine will reject every call.');
    return new Response(null, { status: 503 });
  }
  // Vercel overwrites x-forwarded-for, so visitors can't forge it. Keyed hash:
  // the engine never receives anyone's real IP.
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  const clientId = createHmac('sha256', key).update(ip).digest('hex').slice(0, 32);

  try {
    return await fetch(`${serverEnv.aiEngineUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-API-Key': key,
        'X-Client-Id': clientId,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    console.error(`[ai-engine] ${path} unreachable:`, e instanceof Error ? e.name : e);
    return new Response(null, { status: 503 });
  }
}

/** Status to give the browser: pass on "slow down" and "bad input", hide the rest. */
export function publicStatus(engineStatus: number): number {
  return engineStatus === 429 || engineStatus === 422 ? engineStatus : 502;
}
