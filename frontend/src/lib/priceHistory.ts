/** Chart points for one asset, built only from real numbers. */

export type AssetTrades = { prices: { time: number; price: number }[]; volume: number; count: number };
export type ChartPoint = { time: number; value: number };

export function buildPriceHistory(
  trades: AssetTrades['prices'],
  /** The price the pool opened at. */
  opening: { time: number; price: number } | null,
  /** The price on-chain now. Differs from the last record if someone traded outside the app. */
  live: { time: number; price: number } | null
): ChartPoint[] {
  const points = trades.map((t) => ({ time: t.time, value: t.price }));
  if (opening) points.unshift({ time: opening.time, value: opening.price });

  const last = points[points.length - 1];
  if (last && live && live.price > 0 && Math.abs(live.price / last.value - 1) > 1e-9) {
    points.push({ time: live.time, value: live.price });
  }

  // The opening price alone is not a history.
  if (points.length < 2) return [];

  // The chart library needs strictly increasing times, and a block can hold
  // several trades.
  let previous = 0;
  return points.map((p) => {
    previous = Math.max(p.time, previous + 1);
    return { time: previous, value: p.value };
  });
}
