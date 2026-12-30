'use client';

import { useQuery } from '@tanstack/react-query';
import { explorerTxUrl } from '@/lib/explorer';
import { timeAgo } from '@/lib/format';

type Activity = {
  txHash: string;
  logIndex: number;
  action: 'BUY' | 'SELL';
  tokenAmount: string;
  price: string;
  timestamp: string;
  assetName: string;
};

export default function RecentActivity() {
  const { data: trades = [], dataUpdatedAt } = useQuery({
    queryKey: ['trades', 'recent'],
    queryFn: async () => {
      const res = await fetch('/api/trades/recent');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ((await res.json()) as { trades: Activity[] }).trades;
    },
    refetchInterval: 15_000,
  });

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-6 h-full">
      <h3 className="text-gray-400 text-sm font-bold mb-4 uppercase tracking-wider flex items-center gap-2">
        <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></span>
        Live Platform Trades
      </h3>

      <div className="space-y-4">
        {trades.length === 0 && (
          <div className="text-gray-600 text-sm text-center py-4">No recent activity</div>
        )}
        {trades.map((t) => {
          const url = explorerTxUrl(t.txHash);
          return (
            <div
              key={`${t.txHash}-${t.logIndex}`}
              className="flex justify-between items-center border-b border-zinc-800 pb-3 last:border-0"
            >
              <div>
                <div className="text-sm font-bold text-white">
                  <span className={t.action === 'BUY' ? 'text-green-400' : 'text-red-400'}>
                    {t.action === 'BUY' ? 'Bought' : 'Sold'}
                  </span>
                  <span className="mx-1">{Number(t.tokenAmount).toFixed(2)}</span>
                  <span className="text-gray-400">{t.assetName}</span>
                </div>
                <div className="text-xs text-zinc-500">
                  Price: ${Number(t.price).toFixed(2)} · {timeAgo(t.timestamp, dataUpdatedAt)}
                </div>
              </div>
              {url ? (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-blue-500 hover:text-blue-400"
                >
                  View ↗
                </a>
              ) : (
                <span className="text-[10px] font-mono text-zinc-600">
                  {t.txHash.slice(0, 6)}…{t.txHash.slice(-4)}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
