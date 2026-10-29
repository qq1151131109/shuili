import { Empty, Typography } from 'antd';

export type RainfallGridPoint = { lon: number; lat: number; mm: number };
export type RainfallGridStation = {
  station_id: number;
  station_name: string;
  lon: number | null;
  lat: number | null;
  total_mm: number;
  weight: number;
  samples: number;
  no_data: boolean;
};
export type RainfallBbox = { min_lon: number; max_lon: number; min_lat: number; max_lat: number };

const SIZE = 24;
const WIDTH = 640;
const HEIGHT = 300;
const PADDING = { left: 64, right: 18, top: 22, bottom: 34 };
const STOPS = [
  [232, 242, 248],
  [186, 216, 233],
  [131, 182, 213],
  [72, 140, 180],
  [18, 86, 122],
];

function colorFor(ratio: number): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const scaled = clamped * (STOPS.length - 1);
  const index = Math.min(STOPS.length - 2, Math.floor(scaled));
  const t = scaled - index;
  const start = STOPS[index];
  const end = STOPS[index + 1];
  const channel = (offset: number) => Math.round(start[offset] + (end[offset] - start[offset]) * t);
  return `rgb(${channel(0)},${channel(1)},${channel(2)})`;
}

export function RainfallGrid({
  grid,
  stations,
  bbox,
  note,
  emptyText,
}: {
  grid: RainfallGridPoint[];
  stations: RainfallGridStation[];
  bbox: RainfallBbox | null;
  note?: string;
  emptyText?: string;
}) {
  if (!grid.length || !bbox) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText || '站点不足或缺少经纬度，暂不能绘制降雨分布'} />;
  }
  const plotWidth = WIDTH - PADDING.left - PADDING.right;
  const plotHeight = HEIGHT - PADDING.top - PADDING.bottom;
  const lonSpan = Math.max(1e-6, bbox.max_lon - bbox.min_lon);
  const latSpan = Math.max(1e-6, bbox.max_lat - bbox.min_lat);
  const cellWidth = plotWidth / SIZE;
  const cellHeight = plotHeight / SIZE;
  // 站点雨量差异通常只有几毫米，按 0~最大值着色会整片同色；用最小~最大拉伸显示空间差异。
  const values = grid.map((point) => point.mm);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const valueSpan = Math.max(0.1, maxValue - minValue);
  const projectX = (lon: number) => PADDING.left + ((lon - bbox.min_lon) / lonSpan) * plotWidth;
  const projectY = (lat: number) => PADDING.top + ((bbox.max_lat - lat) / latSpan) * plotHeight;
  const located = stations.filter((station) => station.lon !== null && station.lat !== null);

  return (
    <div>
      <svg role="img" aria-label="降雨空间分布示意" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        {grid.map((point, index) => (
          <rect
            key={`${index}-${point.lon}-${point.lat}`}
            x={projectX(point.lon) - cellWidth / 2}
            y={projectY(point.lat) - cellHeight / 2}
            width={cellWidth + 0.4}
            height={cellHeight + 0.4}
            fill={colorFor((point.mm - minValue) / valueSpan)}
          />
        ))}
        <rect x={PADDING.left} y={PADDING.top} width={plotWidth} height={plotHeight} fill="none" stroke="#c9d4de" />
        {located.map((station) => {
          const x = projectX(station.lon as number);
          const y = projectY(station.lat as number);
          // 无观测的站点不能标 0.0mm：那会把“没到报”读成“实测无雨”。
          const label = station.no_data ? `${station.station_name} 无观测` : `${station.station_name} ${station.total_mm.toFixed(1)}mm`;
          const labelX = Math.min(WIDTH - PADDING.right - 92, Math.max(PADDING.left + 4, x - 44));
          return (
            <g key={station.station_id}>
              <circle cx={x} cy={y} r={4.5} fill="#ffffff" stroke={station.no_data ? '#9aaab6' : '#0f4c6e'} strokeWidth={1.6} strokeDasharray={station.no_data ? '2 2' : undefined} />
              <text
                x={labelX}
                y={Math.max(PADDING.top + 10, y - 8)}
                fontSize={11}
                fill={station.no_data ? '#7a8a96' : '#0f3f5c'}
                stroke="#ffffff"
                strokeWidth={3}
                paintOrder="stroke"
                strokeLinejoin="round"
              >
                {label}
              </text>
            </g>
          );
        })}
        <text x={PADDING.left} y={HEIGHT - 12} fontSize={10} fill="#6b7d8d">
          {bbox.min_lon.toFixed(4)}°E
        </text>
        <text x={WIDTH - PADDING.right - 46} y={HEIGHT - 12} fontSize={10} fill="#6b7d8d">
          {bbox.max_lon.toFixed(4)}°E
        </text>
        <text x={PADDING.left - 4} y={PADDING.top + 4} fontSize={10} fill="#6b7d8d" textAnchor="end">
          {bbox.max_lat.toFixed(4)}°N
        </text>
        <text x={PADDING.left - 4} y={HEIGHT - PADDING.bottom} fontSize={10} fill="#6b7d8d" textAnchor="end">
          {bbox.min_lat.toFixed(4)}°N
        </text>
      </svg>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, fontSize: 12, color: '#6b7d8d' }}>
        <span>{minValue.toFixed(1)} mm</span>
        <span
          aria-hidden
          style={{ width: 180, height: 8, borderRadius: 4, background: `linear-gradient(90deg, ${STOPS.map((stop) => `rgb(${stop.join(',')})`).join(', ')})` }}
        />
        <span>{maxValue.toFixed(1)} mm</span>
        <span style={{ marginLeft: 'auto' }}>色块为插值雨量，白点为雨量站</span>
      </div>
      <Typography.Paragraph type="secondary" className="boundary-note">
        {note || '按站点累计雨量反距离加权插值，仅示意站点间差异，不是雷达回波或等值线产品。'}
      </Typography.Paragraph>
    </div>
  );
}
