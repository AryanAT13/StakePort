'use client';

import { useQuery } from '@tanstack/react-query';
import { parseEvents } from '@/lib/polymarket';

/** Scrolling Polymarket ticker. Decorative, so it hides itself when data is missing. */
export default function MarketPulse() {
  const { data: events = [] } = useQuery({
    queryKey: ['polymarket'],
    queryFn: async () => parseEvents(await (await fetch('/api/polymarket')).json()),
    staleTime: 60_000,
  });
  if (events.length === 0) return null;

  // Repeated four times so the loop looks seamless on wide screens.
  const seamlessLoop = [...events, ...events, ...events, ...events];

  return (
    <div className="w-full bg-black border-y border-zinc-900 py-2 overflow-hidden flex items-center relative z-10">
      <div className="flex animate-marquee hover:[animation-play-state:paused]">
        {seamlessLoop.map((event, i) => (
          <div key={i} className="flex items-center gap-2 mx-8 whitespace-nowrap">
            <span className="text-xs text-gray-400 font-medium">{event.title}:</span>
            <span className="text-xs font-bold text-white">{event.topAnswer}</span>
            <span className={`text-xs font-bold ${event.probability > 0.5 ? 'text-green-400' : 'text-blue-400'}`}>
              {Math.round(event.probability * 100)}%
            </span>
            <span className="text-zinc-800 text-[10px] ml-4">|</span>
          </div>
        ))}
      </div>
    </div>
  );
}
