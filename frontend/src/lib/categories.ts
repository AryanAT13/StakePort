/**
 * Asset categories. The AI engine picks one per asset, so the keys must match
 * `Category` in ai-engine/oracle.py (tests/categories.test.ts checks that).
 */
export const CATEGORIES = {
  LUXURY_GOODS: { filter: 'Luxury', label: 'Luxury Goods' },
  VEHICLE: { filter: 'Vehicles', label: 'Vehicle' },
  REAL_ESTATE: { filter: 'Real Estate', label: 'Real Estate' },
  COMMODITY: { filter: 'Commodities', label: 'Commodity' },
  ART: { filter: 'Art', label: 'Art' },
  INTELLECTUAL_PROPERTY: { filter: 'IP', label: 'Intellectual Property' },
  EQUITY: { filter: 'Equity', label: 'Equity & Securities' },
  REVENUE_CONTRACT: { filter: 'Revenue', label: 'Revenue Contract' },
  DEED: { filter: 'Deeds', label: 'Deed & Title' },
  CARBON_ENERGY: { filter: 'Carbon & Energy', label: 'Carbon & Energy' },
  GENERAL: { filter: 'Other', label: 'Other' },
} as const;

export type Category = keyof typeof CATEGORIES;

/** Human label for a category key. Empty for an asset that has none yet. */
export function categoryLabel(category: string | null | undefined): string {
  return category && Object.hasOwn(CATEGORIES, category) ? CATEGORIES[category as Category].label : '';
}
