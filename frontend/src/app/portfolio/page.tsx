'use client';

// Portfolio.
//
// Trades come from our database, where every row was verified on-chain by the
// server. Balances and prices are read live from the chain. The maths (average
// cost, founder shares, P&L history) lives in lib/portfolio.ts.

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useAccount, useReadContract } from 'wagmi';
import { formatEther } from 'viem';
import Link from 'next/link';
import { ArrowUpRight, TrendingUp, TrendingDown } from 'lucide-react';
import Navbar from '@/components/Navbar';
import PageAtmosphere from '@/components/PageAtmosphere';
import PnLSparkline from '@/components/PnLSparkline';
import VaultSection from '@/components/VaultSection';
import { useSession } from '@/hooks/useSession';
import AssetImage from '@/components/AssetImage';
import { useAssetImages } from '@/hooks/useAssetImages';
import { useSharePrice } from '@/hooks/useSharePrice';
import {
  ASSET_FACTORY_ADDRESS,
  ASSET_FACTORY_ABI,
  REAL_WORLD_ASSET_ABI,
} from '@/constants/contracts';
import { formatCompactUsd } from '@/lib/format';
import {
  buildPositions,
  claimedByAsset,
  costBasis as computeCostBasis,
  pnlHistory,
  type LedgerTrade,
  type Position,
} from '@/lib/portfolio';

const NO_TRADES: LedgerTrade[] = [];

// Distinct colours for the allocation bar — cycled by index.
const ALLOC_COLORS = [
  '#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#f472b6', '#fb923c', '#22d3ee',
];

type RowReport = {
  name: string;
  symbol: string;
  price: number;
  value: number;
  costBasis: number;
  pnl: number | null;
  pnlPct: number | null;
};

/** Single holdings row. Reads its own on-chain data and reports it upwards. */
function AssetRow({
  assetAddress,
  userAddress,
  position,
  onReport,
}: {
  assetAddress: `0x${string}`;
  userAddress: `0x${string}`;
  position?: Position;
  onReport: (addr: string, r: RowReport | null) => void;
}) {
  const { data: name } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'assetName' });
  const { data: symbol } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'symbol' });
  const { data: balance } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'balanceOf', args: [userAddress] });
  const { sold, price: sharePrice } = useSharePrice(assetAddress);
  const { data: assetUrl } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'assetUrl' });
  const { data: creator } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'creator' });
  const { data: valuation } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'valuation' });

  const [thumb] = useAssetImages(assetUrl);

  const userBalance = balance ? parseFloat(formatEther(balance as bigint)) : 0;
  const currentPrice = sharePrice ?? 0;
  const value = userBalance * currentPrice;

  const isCreator =
    !!creator && userAddress && userAddress.toLowerCase() === (creator as string).toLowerCase();
  const valuationNum = valuation ? parseFloat(formatEther(valuation as bigint)) : 0;

  const knownCost = computeCostBasis(
    userBalance,
    position,
    isCreator && valuationNum > 0 ? valuationNum / 1000 : null
  );
  const hasCostBasis = knownCost !== null && knownCost > 0;
  const costBasis = hasCostBasis ? knownCost : 0;
  const pnl = hasCostBasis ? value - costBasis : null;
  const pnlPct = hasCostBasis ? ((value - costBasis) / costBasis) * 100 : null;
  const pnlPositive = (pnl ?? 0) >= 0;

  // Report up so the parent can roll totals + find best/worst.
  useEffect(() => {
    if (!balance || (balance as bigint) === 0n || !name || sharePrice === undefined) {
      onReport(assetAddress, null);
      return;
    }
    onReport(assetAddress, {
      name: name as string,
      symbol: (symbol as string) ?? '',
      price: currentPrice,
      value,
      costBasis,
      pnl,
      pnlPct,
    });
  }, [assetAddress, balance, name, symbol, sharePrice, currentPrice, value, costBasis, pnl, pnlPct, onReport]);

  if (!balance || (balance as bigint) === 0n) return null;
  if (!name || sharePrice === undefined) return null;

  return (
    <tr className="border-t border-zinc-900 hover:bg-white/[0.015] transition group">
      <td className="py-4 px-5">
        <div className="flex items-center gap-3">
          <div className="relative w-10 h-10 rounded-lg overflow-hidden border border-zinc-900 flex-shrink-0">
            <AssetImage src={thumb} alt="" sizes="40px" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate flex items-center gap-2">
              {name as string}
              {isCreator && (
                <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/25">
                  Founder
                </span>
              )}
            </div>
            <div className="text-[10px] text-zinc-500 mt-0.5 font-mono uppercase tracking-wider">{symbol as string}</div>
          </div>
        </div>
      </td>

      <td className="py-4 px-5 text-right">
        <div className="text-sm font-mono text-zinc-200 tabular-nums">{userBalance.toFixed(2)}</div>
        {hasCostBasis && (
          <div className="text-[10px] text-zinc-600 mt-0.5 font-mono tabular-nums">
            avg ${(costBasis / userBalance).toFixed(2)}
          </div>
        )}
      </td>

      <td className="py-4 px-5 text-right text-sm font-mono text-zinc-200 tabular-nums">
        ${currentPrice.toFixed(2)}
        {sold && <div className="text-[10px] text-zinc-500 mt-0.5 font-sans">buyout payout</div>}
      </td>

      <td className="py-4 px-5 text-right">
        <div className="font-mono font-semibold text-white tabular-nums">{formatCompactUsd(value)}</div>
        {pnl !== null && pnlPct !== null && (
          <div className={`text-[10px] mt-0.5 font-mono tabular-nums ${pnlPositive ? 'text-emerald-400' : 'text-red-400'}`}>
            {pnlPositive ? '+' : ''}{formatCompactUsd(pnl)} ({pnlPositive ? '+' : ''}{pnlPct.toFixed(1)}%)
          </div>
        )}
      </td>

      <td className="py-4 px-5 text-right">
        <Link
          href={`/asset/${assetAddress}`}
          className="inline-flex items-center gap-1 text-xs text-zinc-400 group-hover:text-white transition px-3 py-1.5 rounded-full border border-zinc-800 group-hover:border-zinc-600"
        >
          {sold ? 'Claim' : 'Trade'}
          <ArrowUpRight className="w-3 h-3" />
        </Link>
      </td>
    </tr>
  );
}

export default function Portfolio() {
  const { address, isConnected } = useAccount();
  const { user, loading: sessionLoading, resolved: sessionResolved } = useSession();
  const router = useRouter();

  // Routing rules — see /markets/page.tsx for the rationale.
  useEffect(() => {
    if (sessionLoading || !sessionResolved) return;
    if (!user) {
      router.replace(isConnected ? '/onboarding' : '/');
      return;
    }
    if (!user.onboarded) router.replace('/onboarding');
  }, [sessionLoading, sessionResolved, user, isConnected, router]);

  const { data: assetList } = useReadContract({
    address: ASSET_FACTORY_ADDRESS,
    abi: ASSET_FACTORY_ABI,
    functionName: 'getDeployedAssets',
  });
  const assets = useMemo(() => (assetList as `0x${string}`[] | undefined) ?? [], [assetList]);

  // ---- Verified trades --------------------------------------------------
  const { data: trades = NO_TRADES } = useQuery({
    queryKey: ['trades', 'mine', user?.walletAddress],
    queryFn: async () => {
      const res = await fetch('/api/trades', { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ((await res.json()) as { trades: LedgerTrade[] }).trades;
    },
    // Someone else's cost basis must never be applied to this wallet's balances.
    enabled: !!user && user.walletAddress === address?.toLowerCase(),
  });
  const positions = useMemo(() => buildPositions(trades), [trades]);
  const claimed = useMemo(() => claimedByAsset(trades), [trades]);

  // ---- Row reports -----------------------------------------------------
  const [reports, setReports] = useState<Record<string, RowReport>>({});
  const handleReport = useMemo(
    () => (addr: string, r: RowReport | null) =>
      setReports((prev) => {
        const k = addr.toLowerCase();
        if (r === null) {
          if (!(k in prev)) return prev;
          const next = { ...prev };
          delete next[k];
          return next;
        }
        const existing = prev[k];
        if (
          existing &&
          existing.price === r.price &&
          existing.value === r.value &&
          existing.costBasis === r.costBasis &&
          existing.pnl === r.pnl &&
          existing.pnlPct === r.pnlPct
        ) return prev;
        return { ...prev, [k]: r };
      }),
    []
  );

  const sparkPoints = useMemo(
    () => pnlHistory(trades, Object.fromEntries(Object.entries(reports).map(([k, r]) => [k, r.price]))),
    [trades, reports]
  );

  // ---- Roll-ups for KPIs + chips ---------------------------------------
  const reportList = Object.entries(reports);
  const totalValue = reportList.reduce((sum, [, r]) => sum + r.value, 0);
  const totalCostBasis = reportList.reduce((sum, [, r]) => sum + r.costBasis, 0);
  // Only positions whose cost is known. Shares received as a transfer have none,
  // and counting their full value as profit would be wrong.
  const totalPnl = totalCostBasis > 0 ? reportList.reduce((sum, [, r]) => sum + (r.pnl ?? 0), 0) : null;
  const totalPnlPct = totalCostBasis > 0 && totalPnl !== null ? (totalPnl / totalCostBasis) * 100 : null;
  const positionCount = reportList.length;

  const positionsWithPnl = reportList
    .map(([, r]) => r)
    .filter((r) => r.pnlPct !== null) as Array<RowReport & { pnlPct: number; pnl: number }>;
  const topPerformer = positionsWithPnl.reduce<typeof positionsWithPnl[number] | null>(
    (best, r) => (best === null || r.pnlPct > best.pnlPct ? r : best),
    null
  );
  const bottomPerformer = positionsWithPnl.reduce<typeof positionsWithPnl[number] | null>(
    (worst, r) => (worst === null || r.pnlPct < worst.pnlPct ? r : worst),
    null
  );

  if (sessionLoading || !sessionResolved || !user || !user.onboarded) {
    return (
      <main className="min-h-screen text-white flex items-center justify-center">
        <p className="text-xs text-zinc-500 uppercase tracking-[0.22em]">Authenticating…</p>
      </main>
    );
  }
  if (!address) {
    return (
      <main className="min-h-screen text-white">
        <Navbar />
        <div className="max-w-3xl mx-auto px-6 py-24 text-center">
          <p className="eyebrow mb-3">Portfolio</p>
          <h1 className="text-3xl font-semibold mb-3">Reconnect your wallet.</h1>
          <p className="text-zinc-400">Your holdings live on-chain — we need the wallet to read them.</p>
        </div>
      </main>
    );
  }

  return (
    <main className="relative min-h-screen text-white">
      <PageAtmosphere tone="emerald" />
      <Navbar />

      <div className="relative z-10 max-w-6xl mx-auto px-6 py-12 md:py-14">
        <div className="mb-10">
          <p className="eyebrow mb-2">Portfolio</p>
          <h1 className="text-3xl md:text-4xl font-semibold tracking-[-0.02em]">Your holdings</h1>
        </div>

        {/* Summary cards — KPI strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
          <div className="panel p-5">
            <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500 mb-2.5">Total Value</p>
            <p className="text-3xl font-mono font-semibold tracking-tight">{formatCompactUsd(totalValue)}</p>
            <p className="text-[10px] text-zinc-600 mt-2 font-mono tabular-nums">
              cost basis · {formatCompactUsd(totalCostBasis)}
            </p>
          </div>

          {/* Unrealised P&L with embedded sparkline */}
          <div className="panel p-5 md:col-span-1">
            <div className="flex items-start justify-between mb-2.5">
              <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500">Unrealised P&amp;L</p>
              {totalPnl !== null && (
                <span className={`text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded ${totalPnl >= 0 ? 'bg-emerald-500/10 text-emerald-300' : 'bg-red-500/10 text-red-300'}`}>
                  {totalPnl >= 0 ? '+' : ''}{(totalPnlPct ?? 0).toFixed(1)}%
                </span>
              )}
            </div>
            {totalPnl !== null ? (
              <>
                <p className={`text-3xl font-mono font-semibold tracking-tight ${totalPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  {totalPnl >= 0 ? '+' : ''}{formatCompactUsd(totalPnl)}
                </p>
                <div className="mt-3">
                  <PnLSparkline points={sparkPoints} height={56} />
                </div>
              </>
            ) : (
              <p className="text-3xl font-mono font-semibold tracking-tight text-zinc-600">—</p>
            )}
          </div>

          <div className="panel p-5">
            <p className="text-[11px] uppercase tracking-[0.18em] text-zinc-500 mb-2.5">Active Positions</p>
            <p className="text-3xl font-semibold tracking-tight">{positionCount}</p>
            <p className="text-[10px] text-zinc-600 mt-2 font-mono tabular-nums break-all">
              {address.slice(0, 6)}…{address.slice(-4)}
            </p>
          </div>
        </div>

        {/* Top / Bottom performer chips */}
        {(topPerformer || bottomPerformer) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
            {topPerformer && (
              <PerformerChip kind="top" report={topPerformer} />
            )}
            {bottomPerformer && bottomPerformer !== topPerformer && (
              <PerformerChip kind="bottom" report={bottomPerformer} />
            )}
          </div>
        )}

        {/* Allocation strip */}
        {positionCount > 1 && (
          <AllocationStrip reports={reportList} totalValue={totalValue} />
        )}

        {/* Holdings table */}
        <div className="panel overflow-hidden mt-2">
          <div className="hidden md:grid grid-cols-[1fr_140px_120px_160px_120px] px-5 py-3 bg-black/40 border-b border-zinc-900 text-[10px] uppercase tracking-[0.18em] text-zinc-500">
            <div>Asset</div>
            <div className="text-right">Balance</div>
            <div className="text-right">Price</div>
            <div className="text-right">Value · P&amp;L</div>
            <div className="text-right">Action</div>
          </div>

          <table className="w-full">
            <colgroup>
              <col />
              <col className="w-[140px]" />
              <col className="w-[120px]" />
              <col className="w-[160px]" />
              <col className="w-[120px]" />
            </colgroup>
            <tbody>
              {assets.map((addr) => (
                <AssetRow
                  key={addr}
                  assetAddress={addr}
                  userAddress={address}
                  position={positions[addr.toLowerCase()]}
                  onReport={handleReport}
                />
              ))}
            </tbody>
          </table>

          {assetList && positionCount === 0 && (
            <div className="px-6 py-16 text-center">
              <p className="text-zinc-400 mb-2">No positions yet.</p>
              <p className="text-xs text-zinc-600 mb-6">
                Buy your first share from the markets, or list your own asset.
              </p>
              <div className="flex items-center justify-center gap-3">
                <Link href="/markets" className="text-xs px-4 py-2 rounded-full border border-zinc-800 hover:border-zinc-600 transition">
                  Browse markets
                </Link>
                <Link href="/create" className="text-xs px-4 py-2 rounded-full bg-white text-black font-semibold hover:bg-zinc-100 transition">
                  List an asset
                </Link>
              </div>
            </div>
          )}
        </div>

        {positionCount > 0 && totalCostBasis === 0 && (
          <p className="text-[11px] text-zinc-600 mt-4 font-mono">
            P&amp;L appears once you trade.
          </p>
        )}

        {/* Task 5: The Vault — settled / acquired assets. Self-hides when the
            platform has no bought-out assets the user has a stake in. */}
        <VaultSection assets={assets} userAddress={address} claimed={claimed} />
      </div>
    </main>
  );
}

/* ───────────────────────────────────────────────────────────────── */
/* Sub-components                                                    */
/* ───────────────────────────────────────────────────────────────── */

function PerformerChip({
  kind,
  report,
}: {
  kind: 'top' | 'bottom';
  report: RowReport & { pnlPct: number; pnl: number };
}) {
  const positive = report.pnl >= 0;
  const Icon = positive ? TrendingUp : TrendingDown;
  return (
    <div className={`panel p-4 flex items-center gap-4 ${positive ? '' : ''}`}>
      <div
        className={`w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 ${
          positive ? 'bg-emerald-500/10 text-emerald-400' : 'bg-red-500/10 text-red-400'
        }`}
      >
        <Icon className="w-4 h-4" strokeWidth={2.4} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="eyebrow mb-1">{kind === 'top' ? 'Top Performer' : 'Biggest Lag'}</p>
        <p className="text-sm font-semibold truncate">{report.name}</p>
      </div>
      <div className="text-right flex-shrink-0">
        <p
          className={`font-mono font-semibold text-base tabular-nums ${
            positive ? 'text-emerald-400' : 'text-red-400'
          }`}
        >
          {report.pnlPct >= 0 ? '+' : ''}{report.pnlPct.toFixed(1)}%
        </p>
        <p className="text-[10px] text-zinc-600 font-mono tabular-nums mt-0.5">
          {report.pnl >= 0 ? '+' : ''}{formatCompactUsd(report.pnl)}
        </p>
      </div>
    </div>
  );
}

function AllocationStrip({
  reports,
  totalValue,
}: {
  reports: [string, RowReport][];
  totalValue: number;
}) {
  if (totalValue <= 0) return null;
  const sorted = [...reports]
    .map(([, r]) => r)
    .filter((r) => r.value > 0)
    .sort((a, b) => b.value - a.value);

  return (
    <div className="panel p-5 mb-6">
      <div className="flex items-end justify-between mb-3">
        <p className="eyebrow">Allocation</p>
        <p className="text-[10px] text-zinc-600 font-mono tabular-nums">{sorted.length} positions</p>
      </div>
      {/* Stacked bar */}
      <div className="flex h-2 rounded-full overflow-hidden bg-zinc-900 mb-3">
        {sorted.map((r, i) => {
          const pct = (r.value / totalValue) * 100;
          return (
            <div
              key={r.symbol + i}
              style={{ width: `${pct}%`, backgroundColor: ALLOC_COLORS[i % ALLOC_COLORS.length] }}
              title={`${r.name} · ${pct.toFixed(1)}%`}
            />
          );
        })}
      </div>
      {/* Legend */}
      <div className="flex flex-wrap gap-x-5 gap-y-1.5">
        {sorted.slice(0, 5).map((r, i) => {
          const pct = (r.value / totalValue) * 100;
          return (
            <div key={r.symbol + i} className="flex items-center gap-2">
              <span
                className="block w-2 h-2 rounded-sm"
                style={{ backgroundColor: ALLOC_COLORS[i % ALLOC_COLORS.length] }}
              />
              <span className="text-xs text-zinc-300 truncate max-w-[140px]">{r.name}</span>
              <span className="text-[11px] text-zinc-500 font-mono tabular-nums">{pct.toFixed(1)}%</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
