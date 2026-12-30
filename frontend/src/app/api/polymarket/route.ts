import { NextResponse } from 'next/server';
import { simplifyEvents } from '@/lib/polymarket';

/** Top 10 Polymarket events by 24h volume, for the ticker on /markets. */
export async function GET() {
  try {
    const res = await fetch(
      'https://gamma-api.polymarket.com/events?limit=10&active=true&closed=false&order=volume24hr&ascending=false',
      { next: { revalidate: 60 }, signal: AbortSignal.timeout(10_000) }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return NextResponse.json(simplifyEvents(await res.json()));
  } catch (e) {
    console.error('[polymarket]', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: 'Market data unavailable' }, { status: 502 });
  }
}
