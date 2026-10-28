import { Spin } from 'antd';
import { useId } from 'react';
import { formatBusinessTime } from '../../utils/display';
import {
  formatReading,
  formatSeriesSpan,
  sparklineGeometry,
  type SnapshotStation,
  type StationSeriesPoint,
} from './helpers';

type SparklineProps = {
  station: SnapshotStation;
  series: StationSeriesPoint[] | undefined;
  threshold?: number | null;
  loading?: boolean;
  error?: boolean;
};

function shortTime(value: string | null | undefined): string {
  if (!value) return '—';
  return formatBusinessTime(value).slice(5, 16);
}

export function Sparkline({ station, series, threshold, loading, error }: SparklineProps) {
  const gradientId = useId().replace(/:/g, '');
  if (loading) {
    return <div className="gis-sparkline-state"><Spin size="small" /> 过程线加载中</div>;
  }
  if (error) {
    return <div className="gis-sparkline-state is-error">过程线加载失败，当前读数仍按上方数据时间判断</div>;
  }
  const geometry = sparklineGeometry(series, { width: 260, height: 64, threshold });
  if (!geometry) {
    return <div className="gis-sparkline-state">暂无足够历史数据绘制过程线</div>;
  }
  const unit = station.unit && station.unit !== '-' ? ` ${station.unit}` : '';
  const decimals = Math.min(6, Math.max(0, station.decimals ?? 2));
  const last = geometry.points[geometry.points.length - 1];
  const first = series?.[0];
  const finalPoint = series?.[series.length - 1];
  return (
    <div className="gis-sparkline" aria-label={`${station.name}过程线`}>
      <div className="gis-sparkline-head">
        <span>{formatSeriesSpan(series)}</span>
        <span>{geometry.min.toFixed(decimals)}–{geometry.max.toFixed(decimals)}{unit}</span>
      </div>
      <svg viewBox={`0 0 ${geometry.width} ${geometry.height}`} preserveAspectRatio="none" role="img" aria-label={`${station.name}历史过程线，最低 ${geometry.min.toFixed(decimals)}，最高 ${geometry.max.toFixed(decimals)}${unit}`}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#168da2" stopOpacity="0.26" />
            <stop offset="100%" stopColor="#168da2" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path d={geometry.area} fill={`url(#${gradientId})`} />
        {geometry.thresholdY !== null && (
          <line
            x1={0}
            x2={geometry.width}
            y1={geometry.thresholdY}
            y2={geometry.thresholdY}
            className="gis-sparkline-threshold"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <path d={geometry.path} className="gis-sparkline-line" vectorEffect="non-scaling-stroke" />
        <circle cx={last.x} cy={last.y} r={2.6} className="gis-sparkline-dot" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="gis-sparkline-foot">
        <span>{first ? shortTime(first.ts) : '—'}</span>
        {geometry.thresholdY !== null && threshold !== null && threshold !== undefined && (
          <span className="gis-sparkline-threshold-label">汛限 {threshold.toFixed(decimals)}{unit}</span>
        )}
        <span>{finalPoint ? shortTime(finalPoint.ts) : '—'}</span>
      </div>
      <div className="gis-sparkline-latest">最新有效值 {formatReading(station)}</div>
    </div>
  );
}
