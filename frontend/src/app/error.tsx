'use client';

import { useEffect } from 'react';

/** Last resort for any page: offer a retry instead of a blank screen. */
export default function PageError({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => {
    console.error('[page crashed]', error);
  }, [error]);

  return (
    <main className="min-h-screen bg-black text-white flex items-center justify-center px-6">
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight mb-3">Something went wrong.</h1>
        <p className="text-sm text-zinc-400 mb-8">Your wallet and holdings are not affected.</p>
        <button
          onClick={reset}
          className="px-5 py-2.5 rounded-full bg-white text-black text-sm font-medium hover:bg-zinc-100 transition"
        >
          Try again
        </button>
      </div>
    </main>
  );
}
