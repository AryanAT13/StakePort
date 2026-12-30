'use client';

import { useReadContract } from 'wagmi';
import { formatEther } from 'viem';
import { REAL_WORLD_ASSET_ABI } from '@/constants/contracts';

/**
 * What one share is worth right now. After a buyout the pool is empty and
 * getPrice() returns 0, but each share can be redeemed for a fixed payout, so
 * that is its value until it is claimed.
 */
export function useSharePrice(address: `0x${string}`) {
  const asset = { address, abi: REAL_WORLD_ASSET_ABI } as const;
  const { data: sold } = useReadContract({ ...asset, functionName: 'sold' });
  const { data: market } = useReadContract({ ...asset, functionName: 'getPrice' });
  const { data: payout } = useReadContract({
    ...asset, functionName: 'finalCashPerToken', query: { enabled: sold === true },
  });
  const raw = sold === undefined ? undefined : sold ? payout : market;
  return { sold: sold === true, price: raw === undefined ? undefined : Number(formatEther(raw)) };
}
