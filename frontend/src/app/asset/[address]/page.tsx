'use client';

/**
 * Asset detail page — Phase 6 trading terminal.
 *
 * Layout, top → bottom:
 *   Sticky header strip   — image thumb · name · live price · status pill
 *   Two-column main:
 *     LEFT (8/12)
 *       Image carousel        — snap-scroll with paging dots
 *       Price chart           — existing PriceChart in a premium frame
 *       Stats row             — Market Cap · Volume · Spread vs Fair
 *       AI Prospectus card    — Gemini multimodal, full prose
 *       ML Fair Value Gauge   — headline new component; visualises AMM vs
 *                                oracle floor on a discount/premium ruler
 *     RIGHT (4/12)
 *       Context-aware action stack:
 *         - Cash Out  (when sold = true)
 *         - Trade     (when tradingActive + not sold)
 *         - Launchpad (when !tradingActive + isCreator + has shares)
 *         - Buyout    (when !sold + !creator)
 *         - "Market not active" placeholder otherwise
 *
 * Price history and volume come from trades the server verified on-chain. The AI
 * endpoints are cached server-side, so re-renders don't burn Gemini / SerpAPI
 * credits.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from 'wagmi';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { decodeEventLog, formatEther, parseEther } from 'viem';
import { Activity, AlertTriangle, ChevronLeft, ChevronRight, Lock, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import Link from 'next/link';
import Navbar from '@/components/Navbar';
import PriceChart from '@/components/PriceChart';
import RiskAlignmentCard from '@/components/RiskAlignmentCard';
import PageAtmosphere from '@/components/PageAtmosphere';
import { describeComps, type FairValueEstimate } from '@/lib/fairValue';
import { REAL_WORLD_ASSET_ABI, ERC20_ABI, MOCK_USDC_ADDRESS } from '@/constants/contracts';
import { PLACEHOLDER, useAssetImages } from '@/hooks/useAssetImages';
import { apiWrite, readJson } from '@/lib/apiClient';
import { buildPriceHistory, type AssetTrades, type ChartPoint } from '@/lib/priceHistory';
import { flushTrades, queueTrade } from '@/lib/recordTrade';
import { formatCompactUsd } from '@/lib/format';

// Prices move when anyone trades, so poll them about once per block.
const LIVE = { refetchInterval: 12_000 };

/** Turn a wallet / revert error into one line a trader can act on. */
function txErrorMessage(e: Error): string {
  if (/Slippage:/.test(e.message)) return 'Price moved past your slippage limit. Nothing was traded.';
  if (/Offer too low/.test(e.message)) return 'The buyout price went up before you confirmed. Try again.';
  return e.message.split('\n')[0]!.slice(0, 160);
}

export default function AssetDetailsPage() {
  const { address: assetAddressRaw } = useParams();
  const assetAddress = assetAddressRaw as `0x${string}`;
  const { address: userAddress, status: walletStatus } = useAccount();

  // ---- Asset reads ------------------------------------------------------
  const { data: name } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'assetName' });
  const { data: symbol } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'symbol' });
  const { data: valuation } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'valuation' });
  const { data: assetUrl } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'assetUrl' });
  const { data: currentPrice } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'getPrice', query: LIVE });
  const { data: creatorAddress } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'creator' });
  const { data: buyoutMinimum, refetch: refetchBuyoutMinimum } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'minimumBuyoutOffer', query: LIVE });
  const { data: totalSupply } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'totalSupply' });
  const { data: tradingActive } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'tradingActive' });
  const { data: isSold } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'sold' });
  // Phase 9 vesting reads.
  const { data: creatorLocked } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'isCreatorLocked' });
  const { data: creatorUnlockAt } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'creatorUnlockTime' });
  const { data: openedAt } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'liquidityInitializedAt' });
  const { data: assetBalance } = useReadContract({
    address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'balanceOf',
    args: [userAddress as `0x${string}`], query: { enabled: !!userAddress },
  });

  // ---- Currency reads ---------------------------------------------------
  const { data: usdcBalance } = useReadContract({
    address: MOCK_USDC_ADDRESS, abi: ERC20_ABI, functionName: 'balanceOf',
    args: [userAddress as `0x${string}`], query: { enabled: !!userAddress },
  });
  const { data: usdcAllowance } = useReadContract({
    address: MOCK_USDC_ADDRESS, abi: ERC20_ABI, functionName: 'allowance',
    args: [userAddress as `0x${string}`, assetAddress], query: { enabled: !!userAddress },
  });

  const images = useAssetImages(assetUrl);

  // ---- AI Appraiser + ML Oracle ----------------------------------------
  // Anyone gets the cached answer. Generating a missing one needs a signed-in
  // user, so the wallet is part of the key: connecting one asks again.
  const walletSettled = walletStatus === 'connected' || walletStatus === 'disconnected';
  const aiQuery = { enabled: walletSettled, retry: false, staleTime: 5 * 60_000 } as const;
  const { data: prospectusData, isPending: prospectusLoading, error: prospectusFailure } = useQuery({
    ...aiQuery,
    queryKey: ['ai', 'prospectus', assetAddress, userAddress],
    queryFn: async () =>
      readJson<{ prospectus: string }>(
        await apiWrite('/api/ai/prospectus', userAddress, { address: assetAddress }),
        'The AI engine may be offline.'
      ),
  });
  const { data: estimate = null, isPending: fairValueLoading, error: fairValueFailure } = useQuery({
    ...aiQuery,
    queryKey: ['ai', 'fair-value', assetAddress, userAddress],
    queryFn: async () =>
      readJson<FairValueEstimate>(
        await apiWrite('/api/ai/fair-value', userAddress, { address: assetAddress }),
        'Oracle offline'
      ),
  });
  const prospectus = prospectusData?.prospectus ?? '';
  const prospectusError = prospectusFailure?.message ?? null;
  const fairValueError = fairValueFailure?.message ?? null;
  const fairValue = estimate?.fairValue ?? null;

  // ---- Price history + volume (verified trades) -------------------------
  const { data: history, status: tradesStatus, dataUpdatedAt } = useQuery({
    queryKey: ['trades', 'asset', assetAddress],
    queryFn: async () =>
      readJson<AssetTrades>(await fetch(`/api/trades/asset/${assetAddress}`), 'Unavailable'),
    refetchInterval: 15_000,
  });
  const chartPoints = useMemo(() => {
    if (!history) return [];
    const opening =
      openedAt && valuation
        ? { time: Number(openedAt), price: parseFloat(formatEther(valuation)) / 1000 }
        : null;
    const live = currentPrice
      ? { time: Math.floor(dataUpdatedAt / 1000), price: parseFloat(formatEther(currentPrice)) }
      : null;
    return buildPriceHistory(history.prices, opening, live);
  }, [history, dataUpdatedAt, openedAt, valuation, currentPrice]);

  // ---- Writes -----------------------------------------------------------
  const { writeContract, isPending, data: hash, error: writeError } = useWriteContract();
  const { data: receipt, isSuccess: txSuccess, error: txError } = useWaitForTransactionReceipt({ hash });

  // A confirmed tx can change any on-chain value on this page (price, quotes,
  // balances, buyout minimum), so refresh every contract read together.
  const queryClient = useQueryClient();
  // An approval's receipt only has events from the USDC contract.
  const tradedHash =
    txSuccess && receipt?.logs.some((l) => l.address.toLowerCase() === assetAddress.toLowerCase())
      ? receipt.transactionHash
      : undefined;
  useEffect(() => {
    if (!txSuccess) return;
    queryClient.invalidateQueries({ queryKey: ['readContract'] });
    queryClient.invalidateQueries({ queryKey: ['readContracts'] });
  }, [txSuccess, hash, queryClient]);

  // ---- Trade indexing + tx toasts ---------------------------------------
  // On a successful receipt we (a) toast the user with what happened and
  // (b) for a trade or a claim, ask the server to verify and store it. We send
  // only the hash: the server reads the amounts from the chain itself. The
  // notify ref stops StrictMode's double effect from toasting twice.
  const notifiedHash = useRef<string | null>(null);
  useEffect(() => {
    if (!txSuccess || !receipt || !hash) return;
    if (notifiedHash.current === hash) return;
    notifiedHash.current = hash;

    const record = () => {
      if (!userAddress) return;
      // The mined hash can differ from the one we sent if the wallet sped it up.
      queueTrade(receipt.transactionHash, userAddress);
      flushTrades(userAddress).then((result) => {
        queryClient.invalidateQueries({ queryKey: ['trades'] });
        if (result === 'signed_out') toast.info('Sign in to add this trade to your history.');
      });
    };

    let recordedTrade = false;
    for (const log of receipt.logs) {
      try {
        const decoded = decodeEventLog({
          abi: REAL_WORLD_ASSET_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === 'Traded') {
          const args = decoded.args as unknown as {
            action: string; amountIn: bigint; amountOut: bigint;
          };
          const isBuy = args.action === 'BUY';
          const tokenAmount = formatEther(isBuy ? args.amountOut : args.amountIn);
          const tokenPretty = parseFloat(tokenAmount).toFixed(2);

          toast.success(
            `${isBuy ? 'Bought' : 'Sold'} ${tokenPretty} ${(symbol as string) ?? ''}`.trim()
          );

          record();
          recordedTrade = true;
          break;
        }
        if (decoded.eventName === 'BuyoutProposed') {
          toast.success('Buyout executed — asset acquired.');
          recordedTrade = true;
          break;
        }
        if (decoded.eventName === 'CashedOut') {
          toast.success('Share claimed.');
          record();
          recordedTrade = true;
          break;
        }
        if (decoded.eventName === 'LiquidityAdded') {
          toast.success('Market initialised — trading is live.');
          recordedTrade = true;
          break;
        }
      } catch {/* not a recognised event in this ABI, keep scanning */}
    }
    if (!recordedTrade) {
      // Approval, or some other event our ABI doesn't decode. Generic toast.
      toast.success('Transaction confirmed.');
    }
  }, [txSuccess, receipt, hash, symbol, userAddress, queryClient]);

  // Write-error toasts. Wallet rejection is suppressed because it's a
  // user-initiated cancel, not an error worth flagging.
  useEffect(() => {
    if (!writeError) return;
    const msg = txErrorMessage(writeError);
    if (!/rejected|denied/i.test(msg)) toast.error(msg);
  }, [writeError]);
  useEffect(() => {
    if (txError) toast.error(txErrorMessage(txError));
  }, [txError]);

  // ---- Derived values ---------------------------------------------------
  const isCreator = !!userAddress && !!creatorAddress && userAddress.toLowerCase() === (creatorAddress as string).toLowerCase();
  const priceNum = currentPrice ? parseFloat(formatEther(currentPrice as bigint)) : 0;
  const supplyNum = totalSupply ? parseFloat(formatEther(totalSupply as bigint)) : 1000;
  const marketCap = priceNum * supplyNum;
  const valuationNum = valuation ? parseFloat(formatEther(valuation as bigint)) : 0;

  // ---- Loading state ----------------------------------------------------
  if (!name) {
    return (
      <main className="min-h-screen bg-black text-white">
        <Navbar />
        <div className="max-w-7xl mx-auto px-6 py-20 text-center">
          <p className="text-xs uppercase tracking-[0.22em] text-zinc-500">Loading market…</p>
        </div>
      </main>
    );
  }

  return (
    <main className="relative min-h-screen text-white">
      <PageAtmosphere tone="cyan" />
      <Navbar />

      {/* Header strip */}
      <AssetHeader
        name={name as string}
        symbol={symbol as string}
        thumb={images[0]!}
        price={priceNum}
        sold={!!isSold}
        tradingActive={!!tradingActive}
      />

      <div className="relative z-10 max-w-7xl mx-auto px-6 py-8 grid grid-cols-12 gap-6 lg:gap-8">
        {/* LEFT 8/12 — visual + narrative.
            Phase 8: stats row moved out to the right rail so the
            prospectus can take the full column width. */}
        <div className="col-span-12 lg:col-span-8 space-y-6 lg:space-y-8">
          <ImageCarousel images={images} sold={!!isSold} />

          <ChartFrame sold={!!isSold} points={chartPoints} status={tradesStatus} />

          {/* Task 3: Risk Alignment — buyer-only, directly below the price
              graph. Quant-scored (factor model) + LLM one-liner. */}
          <RiskAlignmentCard
            assetAddress={assetAddress}
            isCreator={isCreator}
            ready={!!creatorAddress && !fairValueLoading}
            category={estimate?.category ?? null}
          />

          <AIProspectusCard prospectus={prospectus} loading={prospectusLoading} error={prospectusError} />
        </div>

        {/* RIGHT 4/12 — action + risk + oracle + dense stats grid.
            Order chosen so the user reads top-down: act → confidence cue
            → real-world anchor → raw numbers. */}
        <div className="col-span-12 lg:col-span-4 space-y-4">
          {isSold && (
            <CashOutPanel
              userAddress={userAddress}
              assetBalance={assetBalance as bigint | undefined}
              symbol={symbol as string}
              writeContract={writeContract}
              assetAddress={assetAddress}
              isPending={isPending}
            />
          )}

          {!isSold && tradingActive && (
            <TradePanel
              assetAddress={assetAddress}
              symbol={(symbol as string) ?? ''}
              usdcBalance={usdcBalance as bigint | undefined}
              assetBalance={assetBalance as bigint | undefined}
              allowance={usdcAllowance as bigint | undefined}
              writeContract={writeContract}
              isPending={isPending}
              isCreator={isCreator}
              creatorLocked={!!creatorLocked}
              creatorUnlockAt={creatorUnlockAt as bigint | undefined}
              userAddress={userAddress}
              tradedHash={tradedHash}
            />
          )}

          {!isSold && !tradingActive && isCreator && assetBalance && (assetBalance as bigint) > 0n && (
            <LaunchpadPanel
              assetAddress={assetAddress}
              valuation={valuation as bigint | undefined}
              allowance={usdcAllowance as bigint | undefined}
              writeContract={writeContract}
              isPending={isPending}
            />
          )}

          {!isSold && tradingActive && !isCreator && (
            <BuyoutPanel
              assetAddress={assetAddress}
              buyoutMinimum={buyoutMinimum}
              refetchMinimum={async () => (await refetchBuyoutMinimum({ throwOnError: true })).data}
              allowance={usdcAllowance as bigint | undefined}
              writeContract={writeContract}
              isPending={isPending}
            />
          )}

          {!isSold && !tradingActive && !isCreator && (
            <div className="panel p-6 text-center">
              <p className="eyebrow mb-3">Status</p>
              <p className="text-sm text-zinc-400">
                Market not yet initialised by the creator.
              </p>
            </div>
          )}

          {/* ML Oracle — narrow-column variant (stacked header, 2-stat footer). */}
          <MLFairValueGauge
            estimate={estimate}
            marketCap={marketCap}
            buyoutCost={buyoutMinimum && !isSold ? parseFloat(formatEther(buyoutMinimum)) : null}
            loading={fairValueLoading}
            error={fairValueError}
          />

          {/* Dense 2x2 stat grid. Sits under the oracle so the right rail
              ends in a tight block of numbers — feels like a trading
              terminal sidecar rather than an info dump. */}
          <StatsGrid
            marketCap={marketCap}
            valuation={valuationNum}
            volume={history?.volume ?? null}
            fairValue={fairValue}
          />
        </div>
      </div>
    </main>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* HEADER STRIP                                                            */
/* ══════════════════════════════════════════════════════════════════════ */

function AssetHeader({
  name, symbol, thumb, price, sold, tradingActive,
}: {
  name: string; symbol: string; thumb: string; price: number; sold: boolean; tradingActive: boolean;
}) {
  return (
    <div className="border-b border-zinc-900 bg-black/60 backdrop-blur-xl">
      <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-6">
        <Link href="/markets" className="text-xs text-zinc-500 hover:text-zinc-300 transition hidden md:flex items-center gap-1">
          <ChevronLeft className="w-3.5 h-3.5" /> Markets
        </Link>

        <div className="flex items-center gap-3 min-w-0 flex-1">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={thumb} alt="" className="w-10 h-10 rounded-lg object-cover border border-zinc-900 flex-shrink-0" />
          <div className="min-w-0">
            <h1 className="text-base md:text-lg font-semibold tracking-tight truncate">{name}</h1>
            {symbol && (
              <p className="text-[10px] text-zinc-500 font-mono uppercase tracking-wider">{symbol}</p>
            )}
          </div>
        </div>

        <div className="hidden md:flex items-center gap-6">
          <div className="text-right">
            <p className="text-[10px] uppercase tracking-[0.18em] text-zinc-500">Price</p>
            <p className="text-base font-mono font-semibold tabular-nums">
              {price > 0 ? `$${price.toFixed(2)}` : '$—'}
            </p>
          </div>
          <StatusPill sold={sold} tradingActive={tradingActive} />
        </div>
      </div>
    </div>
  );
}

function StatusPill({ sold, tradingActive }: { sold: boolean; tradingActive: boolean }) {
  if (sold) {
    return (
      <span className="text-[10px] font-bold uppercase tracking-wider text-red-300 bg-red-500/10 border border-red-500/20 px-2.5 py-1 rounded-full">
        Target Acquired
      </span>
    );
  }
  if (tradingActive) {
    return (
      <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-full">
        <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse" />
        Live
      </span>
    );
  }
  return (
    <span className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 bg-zinc-500/10 border border-zinc-700 px-2.5 py-1 rounded-full">
      Pending
    </span>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* IMAGE CAROUSEL                                                          */
/* ══════════════════════════════════════════════════════════════════════ */

function ImageCarousel({ images, sold }: { images: string[]; sold: boolean }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [activeIdx, setActiveIdx] = useState(0);

  function go(delta: number) {
    const el = scrollRef.current;
    if (!el) return;
    const next = Math.max(0, Math.min(images.length - 1, activeIdx + delta));
    const child = el.children[next] as HTMLElement | undefined;
    child?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    setActiveIdx(next);
  }

  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const idx = Math.round(el.scrollLeft / el.clientWidth);
    if (idx !== activeIdx) setActiveIdx(idx);
  }

  return (
    <div className="relative">
      <div className="relative rounded-2xl border border-zinc-900 overflow-hidden">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="flex overflow-x-auto snap-x snap-mandatory [&::-webkit-scrollbar]:hidden"
          style={{ scrollbarWidth: 'none' }}
        >
          {images.map((src, i) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={i}
              src={src}
              alt={`View ${i + 1}`}
              className="snap-center flex-shrink-0 w-full aspect-[4/3] object-cover bg-zinc-900"
              onError={(e) => { (e.currentTarget as HTMLImageElement).src = PLACEHOLDER; }}
            />
          ))}
        </div>

        {/* SOLD overlay */}
        {sold && (
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center pointer-events-none">
            <span className="text-3xl md:text-5xl font-black tracking-tighter uppercase text-white border-2 border-white px-6 py-3 rotate-[-8deg]">
              Sold
            </span>
          </div>
        )}

        {/* Arrows — only when multi-image */}
        {images.length > 1 && (
          <>
            <button
              onClick={() => go(-1)}
              disabled={activeIdx === 0}
              className="absolute top-1/2 left-3 -translate-y-1/2 w-9 h-9 rounded-full bg-black/60 backdrop-blur hover:bg-black/80 disabled:opacity-0 disabled:cursor-not-allowed text-white flex items-center justify-center transition"
              aria-label="Previous image"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => go(1)}
              disabled={activeIdx === images.length - 1}
              className="absolute top-1/2 right-3 -translate-y-1/2 w-9 h-9 rounded-full bg-black/60 backdrop-blur hover:bg-black/80 disabled:opacity-0 disabled:cursor-not-allowed text-white flex items-center justify-center transition"
              aria-label="Next image"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </>
        )}
      </div>

      {/* Paging dots */}
      {images.length > 1 && (
        <div className="flex justify-center gap-1.5 mt-4">
          {images.map((_, i) => (
            <button
              key={i}
              onClick={() => { setActiveIdx(i); const child = scrollRef.current?.children[i] as HTMLElement; child?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' }); }}
              className={`h-1.5 rounded-full transition-all ${i === activeIdx ? 'w-6 bg-white' : 'w-1.5 bg-zinc-700 hover:bg-zinc-500'}`}
              aria-label={`Go to image ${i + 1}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* CHART FRAME                                                             */
/* ══════════════════════════════════════════════════════════════════════ */

function ChartFrame({
  sold, points, status,
}: {
  sold: boolean; points: ChartPoint[]; status: 'pending' | 'error' | 'success';
}) {
  return (
    <div className="relative bg-zinc-950/70 border border-zinc-900 rounded-2xl p-4 md:p-6">
      <div className="flex items-baseline justify-between mb-2">
        <p className="eyebrow">Price History</p>
        <p className="text-[11px] text-zinc-600 font-mono">verified on-chain trades</p>
      </div>
      <div className="relative h-[300px]">
        {sold && (
          <div className="absolute inset-0 z-10 bg-black/40 backdrop-blur-[2px] flex items-center justify-center pointer-events-none">
            <span className="text-2xl font-black tracking-tighter uppercase text-white/90 border-2 border-white/70 px-4 py-2 rotate-[-6deg]">
              Sold
            </span>
          </div>
        )}
        {points.length > 0 ? (
          <PriceChart points={points} />
        ) : (
          <div className="h-full flex items-center justify-center text-center text-sm text-zinc-500">
            {status === 'pending'
              ? 'Loading price history…'
              : status === 'error'
              ? 'Price history is unavailable right now.'
              : 'No trades yet. The chart starts with the first one.'}
          </div>
        )}
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* STATS ROW                                                               */
/* ══════════════════════════════════════════════════════════════════════ */

function StatsGrid({
  marketCap, valuation, volume, fairValue,
}: {
  marketCap: number; valuation: number; volume: number | null; fairValue: number | null;
}) {
  const spread = fairValue && fairValue > 0 && marketCap > 0 ? ((marketCap - fairValue) / fairValue) * 100 : null;
  return (
    <div className="grid grid-cols-2 gap-3">
      <Stat label="Market Cap" value={marketCap > 0 ? formatCompactUsd(marketCap) : '—'} />
      <Stat label="Valuation" value={valuation > 0 ? formatCompactUsd(valuation) : '—'} />
      <Stat label="Volume" value={volume === null ? '—' : formatCompactUsd(volume)} />
      <Stat
        label="Vs Fair"
        value={spread === null ? '—' : `${spread > 0 ? '+' : ''}${spread.toFixed(1)}%`}
        valueClass={spread === null ? '' : spread > 0 ? 'text-red-400' : 'text-emerald-400'}
      />
    </div>
  );
}

function Stat({ label, value, valueClass = '' }: { label: string; value: string; valueClass?: string }) {
  return (
    <div className="panel p-4">
      <p className="text-[10px] uppercase tracking-[0.18em] text-zinc-500 mb-2">{label}</p>
      <p className={`text-base font-mono font-semibold tabular-nums ${valueClass}`}>{value}</p>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* AI PROSPECTUS CARD                                                      */
/* ══════════════════════════════════════════════════════════════════════ */

function AIProspectusCard({
  prospectus, loading, error,
}: {
  prospectus: string; loading: boolean; error: string | null;
}) {
  // The prospectus card spans the full left column and the prose flows
  // naturally across the entire width — one single-column stream, no
  // column-splitting. Wide-and-short instead of tall-and-narrow, which
  // minimises vertical scroll. `max-w-none` defeats any prose max-width so
  // the text truly uses the full container width.
  const paragraphs = prospectus
    ? prospectus.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    : [];

  return (
    <div className="panel p-6 md:p-8">
      <div className="flex items-end justify-between mb-6">
        <div>
          <p className="eyebrow flex items-center gap-2">
            <Sparkles className="w-3 h-3" />Appraiser
          </p>
          <p className="text-xs text-zinc-600 mt-1.5 font-mono">
            Multimodal · Investment Prospectus
          </p>
        </div>
        <span className="hidden md:inline-flex items-center gap-1.5 text-[10px] uppercase tracking-[0.16em] text-zinc-600 border border-zinc-800 rounded-full px-2.5 py-1">
          Christie&apos;s-grade
        </span>
      </div>

      {loading ? (
        <div className="space-y-2.5 animate-pulse">
          <div className="h-3 bg-zinc-900 rounded w-full" />
          <div className="h-3 bg-zinc-900 rounded w-[97%]" />
          <div className="h-3 bg-zinc-900 rounded w-[94%]" />
          <div className="h-3 bg-zinc-900 rounded w-2/3" />
        </div>
      ) : paragraphs.length > 0 ? (
        <div className="max-w-none space-y-4">
          {paragraphs.map((para, i) => (
            <p key={i} className="text-zinc-300 text-sm md:text-[15px] leading-relaxed">
              {para}
            </p>
          ))}
        </div>
      ) : (
        <p className="text-zinc-600 text-sm">{error ?? 'No prospectus available.'}</p>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* ML FAIR VALUE GAUGE                                                     */
/* ══════════════════════════════════════════════════════════════════════ */

function MLFairValueGauge({
  estimate, marketCap, buyoutCost, loading, error,
}: {
  estimate: FairValueEstimate | null; marketCap: number;
  /** What a buyout costs now, premium included. Null once the asset is sold. */
  buyoutCost: number | null; loading: boolean; error: string | null;
}) {
  const fair = estimate?.fairValue ?? null;
  const comps = estimate && describeComps(estimate);
  const weak = estimate?.confidence === 'low';
  // Position on a discount<-fair->premium ruler. We map a ±50% spread to
  // the full 0–100% width and clamp beyond that so extreme outliers don't
  // run off the bar.
  // No market price (sold, or still loading) means nothing to compare.
  const spread = fair && fair > 0 && marketCap > 0 ? ((marketCap - fair) / fair) * 100 : null;
  const position = spread !== null ? Math.max(2, Math.min(98, 50 + spread)) : 50;
  const above = (spread ?? 0) > 0;

  return (
    <div className="bg-zinc-950/70 border border-zinc-900 rounded-2xl p-5">
      {/* Header — stacked for narrow column */}
      <div className="mb-5">
        <p className="eyebrow flex items-center gap-2">
          <Activity className="w-3 h-3" /> ML Fair Value
        </p>
        <p className="text-[10px] text-zinc-600 mt-1 font-mono">
          Screened comps · Isolation Forest
        </p>
      </div>

      {/* Anchor headline */}
      <div className="mb-6">
        {loading ? (
          <div className="h-8 w-32 bg-zinc-900 animate-pulse rounded" />
        ) : fair ? (
          <>
            <p className="text-2xl font-mono font-semibold tabular-nums leading-none">
              {formatCompactUsd(fair)}
            </p>
            <p className="text-[10px] uppercase tracking-[0.18em] text-zinc-500 mt-1.5">
              Anchor · {estimate!.status}
            </p>
            {estimate!.priceLow !== null && estimate!.priceHigh !== null && (
              <p className="text-[11px] text-zinc-500 mt-2 font-mono tabular-nums">
                Typical range {formatCompactUsd(estimate!.priceLow)} – {formatCompactUsd(estimate!.priceHigh)}
              </p>
            )}
          </>
        ) : (
          <p className="text-xs text-zinc-600">{estimate ? 'No comparable listings found' : error ?? 'Oracle offline'}</p>
        )}
        {!loading && comps && <p className="text-[11px] text-zinc-500 mt-2 leading-snug">{comps}</p>}
      </div>

      {/* Gauge ruler */}
      <div className="relative h-2 bg-zinc-900 rounded-full mb-2.5 overflow-visible">
        <div className="absolute inset-0 rounded-full bg-gradient-to-r from-emerald-500/30 via-zinc-700/0 to-red-500/30" />
        <div className="absolute top-[-3px] left-1/2 -translate-x-1/2 w-px h-[14px] bg-zinc-700" />
        {spread !== null && (
          <div
            className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white shadow-[0_0_12px_rgba(255,255,255,0.45)] ring-2 ring-black transition-all duration-700"
            style={{ left: `calc(${position}% - 7px)` }}
          />
        )}
      </div>
      <div className="flex justify-between text-[9px] uppercase tracking-[0.16em] mb-5">
        <span className="text-emerald-400/70">Discount</span>
        <span className="text-zinc-400">Fair</span>
        <span className="text-red-400/70">Premium</span>
      </div>

      {/* Numbers row — 2-stat for narrow column. Anchor lives in the
          headline above, so we don't repeat it. */}
      <div className="grid grid-cols-2 gap-3 pt-4 border-t border-zinc-900">
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] text-zinc-500 mb-1.5">Market</p>
          <p className="text-sm font-mono font-semibold tabular-nums">
            {marketCap > 0 ? formatCompactUsd(marketCap) : '—'}
          </p>
        </div>
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] text-zinc-500 mb-1.5">Spread</p>
          <p className={`text-sm font-mono font-semibold tabular-nums ${spread === null ? '' : above ? 'text-red-400' : 'text-emerald-400'}`}>
            {spread === null ? '—' : `${spread > 0 ? '+' : ''}${spread.toFixed(1)}%`}
          </p>
        </div>
      </div>

      {/* Warning — trimmed for narrow column */}
      {spread !== null && !weak && Math.abs(spread) > 30 && (
        <div className="mt-4 flex items-start gap-2 text-[11px]">
          <AlertTriangle className={`w-3 h-3 mt-0.5 flex-shrink-0 ${above ? 'text-red-400' : 'text-emerald-400'}`} />
          <p className="text-zinc-400 leading-snug">
            {above
              ? 'The market trades above fair value. A buyout would cost more than the asset looks worth.'
              : buyoutCost !== null && fair !== null && buyoutCost < fair
              ? `The market trades below fair value. A buyout at ${formatCompactUsd(buyoutCost)} would cost less than the asset looks worth.`
              : 'The market trades below fair value.'}
          </p>
        </div>
      )}

      {estimate?.category && (
        <p className="text-[10px] text-zinc-600 mt-3.5 font-mono">{estimate.category}</p>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* TRADE PANEL                                                             */
/* ══════════════════════════════════════════════════════════════════════ */

type WriteFn = ReturnType<typeof useWriteContract>['writeContract'];

const MAX_SLIPPAGE_BPS = 5_000; // 50%

/** Two decimals, rounded DOWN: a balance must never look bigger than it is, or
 *  typing the number shown would try to spend more than the wallet holds. */
function floorAmount(raw: bigint): string {
  return formatEther(raw - (raw % 10n ** 16n)).replace(/^(\d+)(?:\.(\d+))?$/, (_, whole, frac = '') => `${whole}.${frac.padEnd(2, '0')}`);
}

function TradePanel({
  assetAddress, symbol, usdcBalance, assetBalance, allowance, writeContract, isPending,
  isCreator, creatorLocked, creatorUnlockAt, userAddress, tradedHash,
}: {
  assetAddress: `0x${string}`; symbol: string;
  usdcBalance: bigint | undefined; assetBalance: bigint | undefined; allowance: bigint | undefined;
  writeContract: WriteFn; isPending: boolean;
  isCreator: boolean; creatorLocked: boolean; creatorUnlockAt: bigint | undefined;
  userAddress: `0x${string}` | undefined;
  /** The latest confirmed trade. Approvals don't count. */
  tradedHash: string | undefined;
}) {
  const [mode, setMode] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('');

  // The amount is spent once the trade confirms, so empty the box.
  const [clearedFor, setClearedFor] = useState(tradedHash);
  if (tradedHash && tradedHash !== clearedFor) {
    setClearedFor(tradedHash);
    setAmount('');
  }

  const [slippage, setSlippage] = useState('1'); // percent

  const userBalRaw = (mode === 'buy' ? usdcBalance : assetBalance) ?? 0n;

  // Phase 9 vesting: the creator's founder shares are frozen for sale until
  // the lockup elapses. This blocks the rug-pull (dumping on retail after a
  // pump) while leaving buyout-driven cashOut fully available. We only gate
  // the SELL side for the creator; buys are always allowed.
  const sellBlockedByVesting = isCreator && mode === 'sell' && creatorLocked;
  const [now] = useState(() => Date.now()); // the label counts whole days, so page-load time is close enough
  const unlockLabel = (() => {
    if (!creatorUnlockAt || creatorUnlockAt === 0n) return null;
    const unlockMs = Number(creatorUnlockAt) * 1000;
    const days = Math.max(0, Math.ceil((unlockMs - now) / 86_400_000));
    return days > 0 ? `${days} day${days === 1 ? '' : 's'}` : 'soon';
  })();

  // For buy: need USDC approval to the asset contract.
  // For sell: need ASSET token approval — we use a sub-contract approve in
  // the existing logic; for now the panel just flags it via a check.
  const parsedAmount = (() => {
    try { return parseEther(amount || '0'); } catch { return 0n; }
  })();
  const overBalance = parsedAmount > userBalRaw;
  const needsApprove = mode === 'buy' ? (allowance ?? 0n) < parsedAmount : false;

  // Slippage guard. The contract quotes the fill at the current price; we send
  // the least we'll accept, and it reverts if the price moves past that.
  const { data: quote } = useReadContract({
    address: assetAddress, abi: REAL_WORLD_ASSET_ABI,
    functionName: mode === 'buy' ? 'quoteBuy' : 'quoteSell',
    args: [parsedAmount], query: { ...LIVE, enabled: parsedAmount > 0n },
  });
  const slippageBps = Math.round(parseFloat(slippage) * 100);
  const slippageValid = slippageBps >= 0 && slippageBps <= MAX_SLIPPAGE_BPS; // false for NaN
  const minOut = quote !== undefined && slippageValid
    ? (quote * BigInt(10_000 - slippageBps)) / 10_000n
    : undefined;
  const fmtOut = (v: bigint | undefined) => {
    if (v === undefined || parsedAmount === 0n) return '—';
    const n = parseFloat(formatEther(v)).toLocaleString(undefined, { maximumFractionDigits: 4 });
    return mode === 'buy' ? `${n} ${symbol}` : `$${n}`;
  };

  function handleApprove() {
    writeContract({
      address: MOCK_USDC_ADDRESS,
      abi: ERC20_ABI,
      functionName: 'approve',
      args: [assetAddress, parseEther('1000000000')], // 1B USDC — once-and-done
    });
  }
  // Saved before it confirms, so closing the tab now doesn't lose the trade.
  const rememberTrade = (hash: string) => { if (userAddress) queueTrade(hash, userAddress); };
  function handleTrade() {
    if (parsedAmount === 0n || !minOut) return; // never trade without a floor
    if (mode === 'buy') {
      writeContract({
        address: assetAddress,
        abi: REAL_WORLD_ASSET_ABI,
        functionName: 'buyTokens',
        args: [parsedAmount, minOut],
      }, { onSuccess: rememberTrade });
    } else {
      // For sell, the contract pulls tokens via _transfer(msg.sender →
      // address(this)) which doesn't need an ERC20 allowance because the
      // asset contract IS the ERC20 (transfers internally). Direct call.
      writeContract({
        address: assetAddress,
        abi: REAL_WORLD_ASSET_ABI,
        functionName: 'sellTokens',
        args: [parsedAmount, minOut],
      }, { onSuccess: rememberTrade });
    }
  }

  return (
    <div className="bg-zinc-950/70 border border-zinc-900 rounded-2xl p-5">
      {/* Tab toggle */}
      <div className="flex bg-black rounded-lg p-1 mb-5">
        <button
          onClick={() => setMode('buy')}
          className={`flex-1 py-2 text-sm font-semibold rounded-md transition ${
            mode === 'buy' ? 'bg-emerald-500/15 text-emerald-300' : 'text-zinc-500 hover:text-zinc-300'
          }`}
        >
          Buy
        </button>
        <button
          onClick={() => setMode('sell')}
          className={`flex-1 py-2 text-sm font-semibold rounded-md transition ${
            mode === 'sell' ? 'bg-red-500/15 text-red-300' : 'text-zinc-500 hover:text-zinc-300'
          }`}
        >
          Sell
        </button>
      </div>

      {/* Amount input */}
      <div className="mb-3">
        <div className="flex justify-between text-[10px] uppercase tracking-wider text-zinc-500 mb-2">
          <span>{mode === 'buy' ? 'You pay' : 'You sell'}</span>
          <span className="font-mono tabular-nums">
            Balance: {floorAmount(userBalRaw)}
          </span>
        </div>
        <div className="relative">
          <input
            type="number"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            inputMode="decimal"
            className="w-full bg-black border border-zinc-800 focus:border-zinc-600 outline-none py-3.5 px-4 pr-16 text-2xl font-mono rounded-lg transition placeholder:text-zinc-700"
          />
          <span className="absolute right-4 top-1/2 -translate-y-1/2 text-zinc-500 text-xs font-mono uppercase tracking-wider">
            {mode === 'buy' ? 'USDC' : symbol}
          </span>
        </div>
      </div>

      {/* Percent shortcuts */}
      <div className="flex gap-1.5 mb-5">
        {[25, 50, 75, 100].map((p) => (
          <button
            key={p}
            onClick={() => setAmount(formatEther((userBalRaw * BigInt(p)) / 100n))}
            className="flex-1 text-[10px] py-1.5 rounded border border-zinc-800 hover:border-zinc-600 text-zinc-400 hover:text-white transition"
          >
            {p}%
          </button>
        ))}
      </div>

      {/* Quote + slippage tolerance */}
      <div className="mb-5 space-y-2 text-[11px]">
        <div className="flex justify-between">
          <span className="text-zinc-500">You receive (est.)</span>
          <span className="font-mono tabular-nums text-zinc-200">{fmtOut(quote)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-zinc-500">Minimum received</span>
          <span className="font-mono tabular-nums text-zinc-200">{fmtOut(minOut)}</span>
        </div>
        <div className="flex items-center justify-between">
          <label htmlFor="slippage" className="text-zinc-500">Slippage</label>
          <div className="flex items-center gap-1.5">
            {['0.5', '1', '3'].map((s) => (
              <button
                key={s}
                onClick={() => setSlippage(s)}
                className={`px-2 py-1 rounded border transition ${
                  slippage === s ? 'border-zinc-500 text-white' : 'border-zinc-800 text-zinc-400 hover:border-zinc-600'
                }`}
              >
                {s}%
              </button>
            ))}
            <input
              id="slippage"
              type="number"
              inputMode="decimal"
              min={0}
              max={MAX_SLIPPAGE_BPS / 100}
              step={0.1}
              value={slippage}
              onChange={(e) => setSlippage(e.target.value)}
              className={`w-14 bg-black border rounded px-2 py-1 text-right font-mono outline-none ${
                slippageValid ? 'border-zinc-800 focus:border-zinc-600' : 'border-red-500/60'
              }`}
            />
            <span className="text-zinc-500">%</span>
          </div>
        </div>
        {!slippageValid && (
          <p className="text-red-400">Enter a value from 0 to {MAX_SLIPPAGE_BPS / 100}%.</p>
        )}
      </div>

      {/* Vesting lock banner — only when the creator tries to sell early. */}
      {sellBlockedByVesting && (
        <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-amber-500/25 bg-amber-500/[0.05] px-3 py-2.5">
          <Lock className="w-3.5 h-3.5 text-amber-400 mt-0.5 flex-shrink-0" />
          <p className="text-[11px] text-amber-200/90 leading-snug">
            Your founder shares are vesting{unlockLabel ? ` — unlock in ${unlockLabel}` : ''}.
            Anti-rug lock; a hostile buyout still pays you out in full.
          </p>
        </div>
      )}

      {/* CTA */}
      <button
        onClick={needsApprove ? handleApprove : handleTrade}
        disabled={isPending || parsedAmount === 0n || overBalance || sellBlockedByVesting || (!needsApprove && !minOut)}
        className={`w-full py-3.5 rounded-lg font-semibold transition disabled:opacity-40 disabled:cursor-not-allowed ${
          needsApprove
            ? 'bg-white text-black hover:bg-zinc-100'
            : mode === 'buy'
            ? 'bg-emerald-500 text-black hover:bg-emerald-400'
            : 'bg-red-500 text-white hover:bg-red-400'
        }`}
      >
        {sellBlockedByVesting
          ? 'Founder shares locked'
          : isPending
          ? 'Confirm in wallet…'
          : overBalance
          ? `Not enough ${mode === 'buy' ? 'USDC' : symbol}`
          : needsApprove
          ? 'Unlock USDC'
          : mode === 'buy'
          ? `Buy ${symbol}`
          : `Sell ${symbol}`}
      </button>

      <p className="text-[10px] text-zinc-600 mt-3 text-center font-mono">
        AMM · x·y=k · 2% fee retained in pool
      </p>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* LAUNCHPAD (creator-only, market not yet initialized)                   */
/* ══════════════════════════════════════════════════════════════════════ */

function LaunchpadPanel({
  assetAddress, valuation, allowance, writeContract, isPending,
}: {
  assetAddress: `0x${string}`; valuation: bigint | undefined;
  allowance: bigint | undefined; writeContract: WriteFn; isPending: boolean;
}) {
  const requiredUsdc = valuation ? (valuation as bigint) / 2n : 0n;
  const approved = (allowance ?? 0n) >= requiredUsdc;

  function handleApprove() {
    writeContract({
      address: MOCK_USDC_ADDRESS, abi: ERC20_ABI, functionName: 'approve',
      args: [assetAddress, parseEther('1000000000')],
    });
  }
  function handleInitialize() {
    // Mirrors the contract: addLiquidity(500 tokens) — contract auto-computes
    // matching USDC from valuation × tokens / totalSupply.
    writeContract({
      address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'addLiquidity',
      args: [parseEther('500')], gas: 5_000_000n,
    });
  }

  return (
    <div className="bg-blue-500/[0.04] border border-blue-500/20 rounded-2xl p-5">
      <p className="eyebrow text-blue-400 mb-2">Launchpad</p>
      <h3 className="text-base font-semibold mb-1.5">Initialize the market.</h3>
      <p className="text-xs text-zinc-400 mb-5 leading-relaxed">
        Deposit 500 shares + ~{formatCompactUsd(parseFloat(formatEther(requiredUsdc)))} USDC to seed the AMM pool and open trading.
      </p>

      {!approved ? (
        <button
          onClick={handleApprove}
          disabled={isPending}
          className="w-full py-3 rounded-lg bg-white text-black font-semibold hover:bg-zinc-100 transition disabled:opacity-40"
        >
          {isPending ? 'Confirm…' : 'Approve USDC'}
        </button>
      ) : (
        <button
          onClick={handleInitialize}
          disabled={isPending}
          className="w-full py-3 rounded-lg bg-emerald-500 text-black font-semibold hover:bg-emerald-400 transition disabled:opacity-40"
        >
          {isPending ? 'Confirm…' : 'Initialize Market'}
        </button>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* BUYOUT (non-creator, not yet sold)                                      */
/* ══════════════════════════════════════════════════════════════════════ */

function BuyoutPanel({
  assetAddress, buyoutMinimum, refetchMinimum, allowance, writeContract, isPending,
}: {
  assetAddress: `0x${string}`; buyoutMinimum: bigint | undefined;
  refetchMinimum: () => Promise<bigint | undefined>;
  allowance: bigint | undefined; writeContract: WriteFn; isPending: boolean;
}) {
  const [checking, setChecking] = useState(false);
  const needsApprove = buyoutMinimum !== undefined && (allowance ?? 0n) < buyoutMinimum;

  function handleApprove() {
    writeContract({
      address: MOCK_USDC_ADDRESS, abi: ERC20_ABI, functionName: 'approve',
      args: [assetAddress, parseEther('1000000000')],
    });
  }
  async function handleBuyout() {
    if (buyoutMinimum === undefined) return;
    // Any trade moves the minimum, so read it again at the last moment.
    setChecking(true);
    const latest = await refetchMinimum().catch(() => undefined);
    setChecking(false);
    if (latest === undefined) {
      toast.error('Could not check the current buyout price. Try again.');
      return;
    }
    // Never spend more than the figure on the button the user just pressed.
    if (latest > buyoutMinimum) {
      toast.info(`The buyout price rose to ${formatCompactUsd(parseFloat(formatEther(latest)))}. Review it and confirm again.`);
      return;
    }
    writeContract({
      address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'initiateBuyout',
      args: [latest],
    });
  }

  return (
    <div className="bg-red-500/[0.04] border border-red-500/20 rounded-2xl p-5">
      <p className="eyebrow text-red-400 mb-2">Hostile Takeover</p>
      <h3 className="text-base font-semibold mb-1.5">Acquire the asset.</h3>
      <p className="text-xs text-zinc-400 mb-4 leading-relaxed">
        Pay 25% above the higher of valuation or market cap. Trading halts and every token holder is cashed out pro-rata.
      </p>

      <div className="bg-black/40 rounded-lg p-3 mb-4 flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-zinc-500">Buyout Price</span>
        <span className="text-base font-mono font-semibold tabular-nums">
          {buyoutMinimum === undefined ? '—' : formatCompactUsd(parseFloat(formatEther(buyoutMinimum)))}
        </span>
      </div>

      {needsApprove ? (
        <button
          onClick={handleApprove}
          disabled={isPending}
          className="w-full py-3 rounded-lg bg-zinc-800 text-zinc-200 font-semibold hover:bg-zinc-700 transition disabled:opacity-40"
        >
          {isPending ? 'Confirm…' : 'Unlock USDC'}
        </button>
      ) : (
        <button
          onClick={handleBuyout}
          disabled={isPending || checking || buyoutMinimum === undefined}
          className="w-full py-3 rounded-lg bg-red-500 text-white font-semibold hover:bg-red-400 transition disabled:opacity-40"
        >
          {checking ? 'Checking price…' : isPending ? 'Confirm…' : 'Execute Buyout'}
        </button>
      )}
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════════ */
/* CASH OUT (sold = true)                                                  */
/* ══════════════════════════════════════════════════════════════════════ */

function CashOutPanel({
  userAddress, assetBalance, symbol, writeContract, assetAddress, isPending,
}: {
  userAddress: `0x${string}` | undefined; assetBalance: bigint | undefined; symbol: string;
  writeContract: WriteFn; assetAddress: `0x${string}`; isPending: boolean;
}) {
  // Mirrors cashOut(): held shares, plus the pool payout owed to the creator.
  // The creator can be owed money while holding zero shares.
  const { data: cashPerToken } = useReadContract({ address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'finalCashPerToken' });
  const { data: poolShare } = useReadContract({
    address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'buyoutShare',
    args: [userAddress as `0x${string}`], query: { enabled: !!userAddress },
  });
  const payout = ((assetBalance ?? 0n) * (cashPerToken ?? 0n)) / 10n ** 18n + (poolShare ?? 0n);

  function handleCashOut() {
    writeContract({
      address: assetAddress, abi: REAL_WORLD_ASSET_ABI, functionName: 'cashOut',
    }, { onSuccess: (hash) => { if (userAddress) queueTrade(hash, userAddress); } });
  }

  return (
    <div className="bg-emerald-500/[0.04] border border-emerald-500/20 rounded-2xl p-5">
      <p className="eyebrow text-emerald-400 mb-2">Payout Available</p>
      <h3 className="text-base font-semibold mb-1.5">Claim your share.</h3>
      <p className="text-xs text-zinc-400 mb-4 leading-relaxed">
        The asset has been acquired. Your share of the total pot is calculated pro-rata
        from your holdings.
      </p>

      <div className="bg-black/40 rounded-lg p-3 mb-4 flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-zinc-500">Your tokens</span>
        <span className="text-base font-mono font-semibold tabular-nums">
          {floorAmount(assetBalance ?? 0n)} {symbol}
        </span>
      </div>
      <div className="bg-black/40 rounded-lg p-3 mb-4 flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-zinc-500">Your payout</span>
        <span className="text-base font-mono font-semibold tabular-nums">
          {formatCompactUsd(parseFloat(formatEther(payout)))}
        </span>
      </div>

      <button
        onClick={handleCashOut}
        disabled={isPending || payout === 0n}
        className="w-full py-3 rounded-lg bg-emerald-500 text-black font-semibold hover:bg-emerald-400 transition disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {isPending ? 'Confirm…' : payout > 0n ? 'Claim Share' : 'Nothing to claim'}
      </button>
    </div>
  );
}
