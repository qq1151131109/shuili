import { Empty } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { formatBusinessTime } from '../utils/display';

type Point = { ts: string; value: number };

export function WaterRainChart({ water, rain, flood }: { water: Point[]; rain: Point[]; flood: number | null }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(320, entry.contentRect.width)));
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  if (!water.length && !rain.length) return <Empty description="最近 24 小时暂无有效观测" />;

  const height = 330;
  const padding = { left: 48, right: 46, top: 26, bottom: 30 };
  const plotWidth = Math.max(10, width - padding.left - padding.right);
  const plotHeight = Math.max(10, height - padding.top - padding.bottom);
  const times = [...water, ...rain].map((point) => new Date(point.ts).getTime()).filter(Number.isFinite);
  const timeMin = Math.min(...times);
  const timeMax = Math.max(...times);
  const waterValues = water.map((point) => point.value);
  const rainValues = rain.map((point) => point.value);
  const lowCandidate = Math.min(...waterValues, ...(flood !== null ? [flood] : []));
  const highCandidate = Math.max(...waterValues, ...(flood !== null ? [flood] : []));
  const span = Math.max(highCandidate - lowCandidate, 0.1);
  const low = lowCandidate - span * 0.12;
  const high = highCandidate + span * 0.12;
  const rainMax = Math.max(...rainValues, 0.1);
  const x = (ts: string) => {
    const value = new Date(ts).getTime();
    return timeMax === timeMin ? padding.left + plotWidth / 2 : padding.left + ((value - timeMin) / (timeMax - timeMin)) * plotWidth;
  };
  const y = (value: number) => padding.top + (1 - (value - low) / (high - low)) * plotHeight;
  const rainY = (value: number) => padding.top + plotHeight * (1 - value / (rainMax * 1.15));
  const waterPath = water.map((point, index) => `${index === 0 ? 'M' : 'L'}${x(point.ts).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ');
  const areaPath = water.length ? `${waterPath} L${x(water[water.length - 1].ts).toFixed(1)},${(padding.top + plotHeight).toFixed(1)} L${x(water[0].ts).toFixed(1)},${(padding.top + plotHeight).toFixed(1)} Z` : '';
  const ticks = [0, 1, 2, 3, 4].map((index) => low + ((high - low) * index) / 4);
  const timeTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => timeMin + (timeMax - timeMin) * ratio);
  const barWidth = Math.max(2, Math.min(10, (plotWidth / Math.max(rain.length, 1)) * 0.55));
  const labelTime = (value: number) => formatBusinessTime(new Date(value).toISOString()).slice(11);

  return (
    <div ref={containerRef} className="water-rain-chart">
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="24 小时水位与雨量过程线">
        <text x={padding.left} y={14} fill="#6d7f8d" fontSize="11">水位 m</text>
        <text x={width - padding.right} y={14} fill="#55a7bd" fontSize="11" textAnchor="end">雨量 mm</text>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={padding.left} x2={width - padding.right} y1={y(tick)} y2={y(tick)} stroke="#edf2f5" />
            <text x={padding.left - 6} y={y(tick) + 4} fill="#8b9aa7" fontSize="10" textAnchor="end">{tick.toFixed(2)}</text>
          </g>
        ))}
        {rain.map((point) => {
          const heightValue = Math.max(1, padding.top + plotHeight - rainY(point.value));
          return <rect key={`rain-${point.ts}`} x={x(point.ts) - barWidth / 2} y={rainY(point.value)} width={barWidth} height={heightValue} fill="#55a7bd" opacity=".72"><title>{`${formatBusinessTime(point.ts)} 雨量 ${point.value.toFixed(1)} mm`}</title></rect>;
        })}
        {flood !== null && Number.isFinite(flood) && (
          <g>
            <line x1={padding.left} x2={width - padding.right} y1={y(flood)} y2={y(flood)} stroke="#d98b1f" strokeDasharray="6 5" />
            <text x={width - padding.right - 4} y={y(flood) - 5} fill="#b16f12" fontSize="10" textAnchor="end">汛限 {flood.toFixed(2)}</text>
          </g>
        )}
        {water.length > 0 && <path d={areaPath} fill="#0f6b87" opacity=".08" />}
        {water.length > 0 && <path d={waterPath} fill="none" stroke="#0f6b87" strokeWidth="2.2" strokeLinejoin="round" />}
        {water.length < 80 && water.map((point) => (
          <circle key={`water-${point.ts}`} cx={x(point.ts)} cy={y(point.value)} r="2.4" fill="#0f6b87">
            <title>{`${formatBusinessTime(point.ts)} 水位 ${point.value.toFixed(2)} m`}</title>
          </circle>
        ))}
        {timeTicks.map((tick) => (
          <text key={tick} x={x(new Date(tick).toISOString())} y={height - 8} fill="#8b9aa7" fontSize="10" textAnchor="middle">{labelTime(tick)}</text>
        ))}
      </svg>
    </div>
  );
}
