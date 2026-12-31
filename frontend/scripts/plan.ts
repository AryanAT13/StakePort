/** Pure planning maths for seed-sepolia.ts, kept apart so it can be tested without a chain. */
import type { SeedAsset } from './catalog.ts';

export const UNIT = 10n ** 18n;
/** Shares the issuer puts in the pool, out of 1,000. */
export const POOL_SHARES = 500n * UNIT;
export const SLIPPAGE_BPS = 100n;

/** Same formula as TradeableAsset._quote, including its rounding. */
export function quote(amountIn: bigint, reserveIn: bigint, reserveOut: bigint): bigint {
  const afterFee = (amountIn * 9_800n) / 10_000n;
  return (reserveOut * afterFee) / (reserveIn + afterFee);
}

export const openingUsdc = (asset: SeedAsset) => (BigInt(asset.valuation) * UNIT * POOL_SHARES) / (1000n * UNIT);

/** Rounded to 3 digits, so sizes read like orders someone placed. */
export function buyAmount(asset: SeedAsset, percent: number): bigint {
  const usdc = (asset.valuation / 2) * (percent / 100);
  return BigInt(Math.round(Number(usdc.toPrecision(3)))) * UNIT;
}

export const sellAmount = (held: bigint, percent: number) => (held * BigInt(Math.round(-percent * 100))) / 10_000n;

export const minOut = (quoted: bigint) => (quoted * (10_000n - SLIPPAGE_BPS)) / 10_000n;

export type Forecast = {
  /** Price per share: at listing, then after each trade. */
  prices: number[];
  /** USDC each trader pays in, ignoring what sales bring back. */
  spend: Map<number, bigint>;
  buyoutCost: bigint;
};

/** Play an asset's trades against a copy of the pool. */
export function forecast(asset: SeedAsset): Forecast {
  let usdc = openingUsdc(asset);
  let shares = POOL_SHARES;
  const held = new Map<number, bigint>();
  const spend = new Map<number, bigint>();
  const price = () => Number((usdc * UNIT) / shares) / 1e18;
  const prices = [price()];
  for (const [trader, percent] of asset.trades) {
    const have = held.get(trader) ?? 0n;
    if (percent > 0) {
      const paid = buyAmount(asset, percent);
      const got = quote(paid, usdc, shares);
      usdc += paid;
      shares -= got;
      held.set(trader, have + got);
      spend.set(trader, (spend.get(trader) ?? 0n) + paid);
    } else {
      const sold = sellAmount(have, percent);
      if (sold === 0n) throw new Error(`${asset.key}: trader ${trader} sells before buying`);
      const got = quote(sold, shares, usdc);
      shares += sold;
      usdc -= got;
      held.set(trader, have - sold);
    }
    prices.push(price());
  }
  const marketCap = (usdc * 1000n * UNIT) / shares;
  const base = BigInt(asset.valuation) * UNIT;
  const buyoutCost = asset.buyout ? ((marketCap > base ? marketCap : base) * 125n) / 100n : 0n;
  return { prices, spend, buyoutCost };
}

export type ImageInfo = { type: 'jpeg' | 'png'; width: number; height: number; bytes: number };

/** Identify a JPEG or PNG by its contents. Null for anything else. */
export function inspectImage(b: Uint8Array): ImageInfo | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length > 24 && view.getUint32(0) === 0x89504e47) {
    return { type: 'png', width: view.getUint32(16), height: view.getUint32(20), bytes: b.length };
  }
  if (b.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    // Start-of-frame markers hold the size. C4, C8 and CC share the range but mean other things.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { type: 'jpeg', height: view.getUint16(i + 5), width: view.getUint16(i + 7), bytes: b.length };
    }
    i += 2 + view.getUint16(i + 2);
  }
  return null;
}
