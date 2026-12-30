/**
 * Shape of a fair-value estimate as the UI sees it, shared by the API routes
 * and the pages that render it.
 */

export type FairValueConfidence = 'high' | 'medium' | 'low' | 'none';

export interface FairValueEstimate {
  fairValue: number;
  category: string;
  status: string;
  // Null on rows cached before the oracle reported how it got its answer.
  confidence: FairValueConfidence | null;
  fetchedCount: number | null;
  comparableCount: number | null;
  discardedCount: number | null;
  priceLow: number | null;
  priceHigh: number | null;
}

/** What the Python engine returns from /api/fair-value. */
export interface EngineFairValue {
  predicted_price: number;
  category: string;
  status: string;
  confidence?: FairValueConfidence;
  fetched_count?: number;
  comparable_count?: number;
  discarded_count?: number;
  price_low?: number | null;
  price_high?: number | null;
}

export function toFairValueEstimate(e: EngineFairValue): FairValueEstimate {
  return {
    fairValue: e.predicted_price,
    category: e.category,
    status: e.status,
    confidence: e.confidence ?? null,
    fetchedCount: e.fetched_count ?? null,
    comparableCount: e.comparable_count ?? null,
    discardedCount: e.discarded_count ?? null,
    priceLow: e.price_low ?? null,
    priceHigh: e.price_high ?? null,
  };
}

/** "Based on 9 of 21 listings. 12 discarded as replicas, parts, wrong models or outliers." */
export function describeComps(e: FairValueEstimate): string | null {
  if (!e.fetchedCount || e.comparableCount === null) return null; // unknown, or nothing found
  const discarded = e.discardedCount
    ? ` ${e.discardedCount} discarded as replicas, parts, wrong models or outliers.`
    : '';
  return `Based on ${e.comparableCount} of ${e.fetchedCount} listings.${discarded}`;
}
