/** Shapes shared by /api/polymarket and the ticker that renders it. */

export type MarketEvent = { title: string; topAnswer: string; probability: number };

type RawMarket = { groupItemTitle?: unknown; outcomePrices?: unknown };

/** `outcomePrices` is a JSON string such as '["0.98", "0.02"]' (Yes, No). */
function yesPrice(market: RawMarket): number {
  try {
    const n = Number(JSON.parse(String(market.outcomePrices))[0]);
    return n >= 0 && n <= 1 ? n : 0;
  } catch {
    return 0;
  }
}

/** Reduce Polymarket's response to one leading answer per event. Entries we can't
 *  read are skipped, and anything that isn't a list gives an empty result. */
export function simplifyEvents(data: unknown): MarketEvent[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((event: { title?: unknown; markets?: unknown } | null) => {
    if (typeof event?.title !== 'string' || !Array.isArray(event.markets)) return [];
    const markets = event.markets.filter((m): m is RawMarket => typeof m === 'object' && m !== null);
    const [top] = markets.sort((a, b) => yesPrice(b) - yesPrice(a));
    if (!top) return [];
    const answer = typeof top.groupItemTitle === 'string' && top.groupItemTitle;
    return [{ title: event.title, topAnswer: answer || 'Yes', probability: yesPrice(top) }];
  });
}

/** For the browser: our own API can answer with an error object instead of a list. */
export function parseEvents(data: unknown): MarketEvent[] {
  if (!Array.isArray(data)) return [];
  return data.filter(
    (e): e is MarketEvent =>
      typeof e?.title === 'string' && typeof e.topAnswer === 'string' && Number.isFinite(e.probability)
  );
}
