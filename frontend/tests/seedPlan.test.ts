import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { CATEGORIES } from '@/lib/categories';
import { ASSETS, TRADERS } from '../scripts/catalog';
import { forecast, inspectImage, minOut, POOL_SHARES, quote, UNIT } from '../scripts/plan';

describe('seed catalogue', () => {
  test('covers every category except the catch-all, with unique titles', () => {
    expect(new Set(ASSETS.map((a) => a.category))).toEqual(new Set(Object.keys(CATEGORIES).filter((c) => c !== 'GENERAL')));
    for (const field of ['key', 'name', 'symbol'] as const) expect(new Set(ASSETS.map((a) => a[field])).size).toBe(ASSETS.length);
  });

  test.each(ASSETS)('$key is complete and honest', (a) => {
    expect(a.trades.length).toBeGreaterThanOrEqual(6);
    expect(a.trades.length).toBeLessThanOrEqual(10);
    expect(a.trades.every(([t]) => t < TRADERS.length)).toBe(true);
    expect(a.description).toContain('demonstration listing on the Sepolia test network');
    expect(a.description.length).toBeLessThan(1000);

    const image = inspectImage(readFileSync(new URL(`../scripts/seed-images/${a.image.file}`, import.meta.url)));
    expect(image?.type).toBe('jpeg');
    expect(Math.min(image!.width, image!.height)).toBeGreaterThanOrEqual(700);
    expect(image!.bytes).toBeLessThan(4 * 1024 * 1024);
    expect(a.image.source).toMatch(/^https:\/\/(commons\.wikimedia\.org\/wiki\/File:|unsplash\.com\/photos\/)/);
    expect(a.image.credit).toMatch(/, (CC|Unsplash|public domain)/);
  });

  test('prices move, but never below the listing price', () => {
    for (const a of ASSETS) {
      const { prices } = forecast(a);
      expect(Math.min(...prices)).toBe(prices[0]);
      expect(Math.max(...prices) / prices[0]!).toBeLessThan(1.3);
      expect(prices.slice(1).some((p, i) => p < prices[i]!)).toBe(true);
    }
  });
});

test('quotes match the contract', () => {
  // 100 USDC into a pool of 1,000 USDC and 500 shares: 500 * 98 / 1098.
  expect(quote(100n * UNIT, 1000n * UNIT, POOL_SHARES)).toBe((POOL_SHARES * 98n) / 1098n);
  expect(minOut(10_000n)).toBe(9_900n);
});

test('selling before buying is a mistake in the plan', () => {
  expect(() => forecast({ ...ASSETS[0]!, trades: [[0, -50]] })).toThrow('sells before buying');
});

test('inspectImage rejects anything that is not a JPEG or PNG', () => {
  for (const text of ['', '<html>', 'GIF89a']) expect(inspectImage(new TextEncoder().encode(text))).toBeNull();
});
