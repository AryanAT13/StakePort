'use client';

import { useMemo } from 'react';
import { useAccount, useReadContracts } from 'wagmi';
import { formatEther } from 'viem';
import { REAL_WORLD_ASSET_ABI } from '@/constants/contracts';

/** Live value of the wallet's shares across every listed asset. */
export default function PortfolioValue({ assetList }: { assetList: `0x${string}`[] }) {
  const { address } = useAccount();

  const contracts = useMemo(
    () =>
      address
        ? assetList.flatMap((asset) => {
            const c = { address: asset, abi: REAL_WORLD_ASSET_ABI } as const;
            return [
              { ...c, functionName: 'balanceOf', args: [address] } as const,
              { ...c, functionName: 'getPrice' } as const,
              // Non-zero only after a buyout, when getPrice() drops to 0 and each
              // share is worth its fixed payout instead.
              { ...c, functionName: 'finalCashPerToken' } as const,
            ];
          })
        : [],
    [assetList, address]
  );
  const { data } = useReadContracts({ contracts, query: { enabled: contracts.length > 0 } });

  let total = 0n;
  for (let i = 0; data && i < data.length; i += 3) {
    const [balance = 0n, price = 0n, payout = 0n] = data
      .slice(i, i + 3)
      .map((r) => r.result as bigint | undefined);
    total += (balance * (payout > 0n ? payout : price)) / 10n ** 18n;
  }

  return (
    <div className="text-3xl font-bold text-white">
      ${Number(formatEther(total)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </div>
  );
}
