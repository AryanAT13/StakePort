'use client';

import { useEffect } from 'react';
import { useAccount } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { useSession } from '@/hooks/useSession';
import { useSiweSignIn } from '@/hooks/useSiweSignIn';
import { flushTrades } from '@/lib/recordTrade';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * Keeps the signed-in session and the connected wallet honest with each other:
 * reports trades that are still waiting when they match, and offers a fresh
 * sign-in when they don't.
 */
export default function SessionSync() {
  const { address } = useAccount();
  const { user } = useSession();
  const { signIn, signing, error } = useSiweSignIn();
  const queryClient = useQueryClient();

  const matches = !!user && !!address && user.walletAddress === address.toLowerCase();

  useEffect(() => {
    if (matches) {
      flushTrades(address!).then(() => queryClient.invalidateQueries({ queryKey: ['trades'] }));
    }
  }, [matches, address, queryClient]);

  if (!user || !address || matches) return null;

  return (
    <div role="alert" className="border-b border-amber-500/25 bg-amber-500/[0.07] px-6 py-2.5 text-xs text-amber-200">
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
        <span>
          You signed in as {short(user.walletAddress)}, but {short(address)} is connected.
          {error && !/rejected|denied/i.test(error) ? ` ${error}` : ''}
        </span>
        <button
          disabled={signing}
          onClick={() => signIn().then(() => window.location.reload(), () => {})}
          className="px-3 py-1 rounded-full border border-amber-500/40 hover:bg-amber-500/10 transition disabled:opacity-50"
        >
          {signing ? 'Check your wallet…' : `Sign in as ${short(address)}`}
        </button>
      </div>
    </div>
  );
}
