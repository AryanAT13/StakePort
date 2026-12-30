'use client';

import { useEffect, useRef } from 'react';
import { createChart, ColorType, AreaSeries, type Time } from 'lightweight-charts';
import type { ChartPoint } from '@/lib/priceHistory';

export default function PriceChart({ points }: { points: ChartPoint[] }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#D4D4D8' },
      grid: { vertLines: { color: '#27272A' }, horzLines: { color: '#27272A' } },
      timeScale: { timeVisible: true },
      width: container.clientWidth,
      height: 300,
    });
    const series = chart.addSeries(AreaSeries, {
      lineColor: '#22c55e',
      topColor: 'rgba(34, 197, 94, 0.4)',
      bottomColor: 'rgba(34, 197, 94, 0)',
      lineWidth: 2,
    });
    series.setData(points.map((p) => ({ time: p.time as Time, value: p.value })));
    chart.timeScale().fitContent();

    const onResize = () => chart.applyOptions({ width: container.clientWidth });
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      chart.remove();
    };
  }, [points]);

  return <div ref={containerRef} className="w-full h-[300px]" />;
}
