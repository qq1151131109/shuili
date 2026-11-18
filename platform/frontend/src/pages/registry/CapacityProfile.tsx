import type { Site } from '../../types/api';
import { formatValue } from '../../utils/display';

type CurvePoint = { level: number; storage_wan_m3: number };
type Layer = { key: string; label: string; value: number | null };

const LAYER_COLORS: Record<string, string> = {
  dead: '#4b6f7a',
  utilization: '#2f8f9d',
  flood: '#c98a3f',
  regulation: '#a05a5a',
};

/**
 * 特征水位剖面示意：左侧按高程画坝体断面与当前水位，右侧画死/兴利/防洪/调洪区间库容。
 * 断面是按坝高与特征水位生成的示意几何，不是设计断面图；数值全部来自库容曲线与水库档案。
 */
export function CapacityProfile({
  site,
  current,
  points,
  layers,
  currentStorage,
  normalStorage,
}: {
  site: Site | null;
  current: number | null;
  points: CurvePoint[];
  layers: Layer[];
  currentStorage: number | null;
  normalStorage: number | null;
}) {
  const W = 760;
  const H = 440;
  const TOP = 24;
  const BOTTOM = 48;
  const SECTION = { x0: 150, x1: 432, crestLeft: 232, crestRight: 318, baseLeft: 172, baseRight: 416 };
  const BAND = { x: 478, min: 22, max: 104 };

  const levels = [
    { key: 'dead_level', label: '死水位', value: site?.dead_level ?? null },
    { key: 'flood_limit_level', label: '汛限水位', value: site?.flood_limit_level ?? null },
    { key: 'normal_level', label: '正常蓄水位', value: site?.normal_level ?? null },
    { key: 'flood_high_level', label: '防洪高水位', value: site?.flood_high_level ?? null },
    { key: 'design_flood_level', label: '设计洪水位', value: site?.design_flood_level ?? null },
    { key: 'check_flood_level', label: '校核洪水位', value: site?.check_flood_level ?? null },
    { key: 'crest_elevation', label: '坝顶高程', value: site?.crest_elevation ?? null },
  ].filter((row) => row.value != null) as Array<{ key: string; label: string; value: number }>;

  const values = [
    ...levels.map((row) => row.value),
    ...points.map((point) => point.level),
    ...(current != null ? [current] : []),
  ].filter((value) => Number.isFinite(value));
  if (!values.length) {
    return <div style={{ padding: 24, color: '#8c8c8c' }}>暂无可绘制的特征水位。</div>;
  }
  const lo = Math.min(...values) - 2;
  const hi = Math.max(...values) + 2;
  const y = (elevation: number) => TOP + ((hi - elevation) / (hi - lo)) * (H - TOP - BOTTOM);
  const baseY = y(lo);
  const crest = site?.crest_elevation ?? Math.max(...values);
  const crestY = y(crest);
  const currentY = current != null ? y(current) : null;

  const upstreamX = (elevation: number) => {
    const ratio = (crest - elevation) / Math.max(0.1, crest - lo);
    return SECTION.crestLeft + (SECTION.baseLeft - SECTION.crestLeft) * Math.min(1, Math.max(0, ratio));
  };
  const waterTopY = currentY == null ? baseY : Math.min(baseY, currentY);
  const waterSurfaceX = current == null ? SECTION.baseLeft : upstreamX(Math.min(current, crest));

  const damPolygon = [
    [SECTION.baseLeft, baseY],
    [SECTION.x0, baseY],
    [SECTION.crestLeft, crestY],
    [SECTION.crestRight, crestY],
    [SECTION.x1, baseY],
    [SECTION.baseRight, baseY],
  ].map(([x, yy]) => `${x},${yy}`).join(' ');

  const waterPolygon = current == null
    ? ''
    : [
        [SECTION.x0, waterTopY],
        [waterSurfaceX, waterTopY],
        [SECTION.baseLeft, baseY],
        [SECTION.x0, baseY],
      ].map(([x, yy]) => `${x},${yy}`).join(' ');

  // 1 m 间距的相邻水位会叠字：标签按最小行距下移，并画引线指回真实高程。
  const LABEL_GAP = 13;
  const sorted = [...levels].sort((a, b) => y(a.value) - y(b.value));
  let cursor = -Infinity;
  const levelLabels = sorted.map((row) => {
    const lineY = y(row.value);
    const labelY = Math.max(lineY, cursor + LABEL_GAP);
    cursor = labelY;
    return { ...row, lineY, labelY };
  });

  const volumeMax = Math.max(1, ...layers.map((layer) => layer.value ?? 0));
  const diff = currentStorage != null && normalStorage != null ? currentStorage - normalStorage : null;

  const layerGeometry = layers.map((layer) => {
    const fromLevelKey = layer.key === 'utilization' ? 'dead_level'
      : layer.key === 'flood' || layer.key === 'regulation' ? 'flood_limit_level'
        : null;
    const toLevelKey = layer.key === 'dead' ? 'dead_level'
      : layer.key === 'utilization' ? 'normal_level'
        : layer.key === 'flood' ? 'flood_high_level'
          : 'check_flood_level';
    const fromRow = fromLevelKey ? levels.find((item) => item.key === fromLevelKey) : null;
    const toRow = levels.find((item) => item.key === toLevelKey);
    const topY = toRow ? y(toRow.value) : null;
    const bottomY = fromRow ? y(fromRow.value) : y(lo);
    return { layer, topY, bottomY };
  });

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="特征水位与库容剖面示意图" style={{ width: '100%', height: 'auto', display: 'block' }}>
      <rect x={0} y={0} width={W} height={H} fill="#fbfcfd" />

      {/* 坝体与库水 */}
      <polygon points={damPolygon} fill="#d8cfba" stroke="#b3a78c" strokeWidth={1.2} />
      {waterPolygon && <polygon points={waterPolygon} fill="#7fc6dd" fillOpacity={0.38} />}
      <line x1={SECTION.crestLeft} x2={SECTION.crestRight} y1={crestY} y2={crestY} stroke="#8a7f66" strokeWidth={2} />

      {/* 特征水位线 + 左侧错行标签 */}
      {levelLabels.map((row) => {
        const accent = row.key === 'flood_limit_level';
        return (
          <g key={row.key}>
            <line x1={SECTION.x0 - 4} x2={SECTION.x1 + 4} y1={row.lineY} y2={row.lineY} stroke={accent ? '#d98b1f' : '#8fa5ad'} strokeOpacity={accent ? 0.9 : 0.5} strokeDasharray={accent ? '6 3' : '3 4'} />
            <polyline points={`${SECTION.x0 - 26},${row.labelY} ${SECTION.x0 - 8},${row.labelY} ${SECTION.x0 - 4},${row.lineY}`} fill="none" stroke="#c2ced6" strokeWidth={0.8} />
            <text x={SECTION.x0 - 30} y={row.labelY + 3} fontSize={10} fill={accent ? '#d98b1f' : '#4f6270'} textAnchor="end">
              {row.label} {row.value.toFixed(2)}
            </text>
          </g>
        );
      })}

      {/* 当前水位 */}
      {current != null && currentY != null && (
        <g>
          <line x1={SECTION.x0} x2={SECTION.x1 + 4} y1={currentY} y2={currentY} stroke="#0f6b87" strokeWidth={1.8} />
          <text x={SECTION.x0} y={currentY - 5} fontSize={10} fill="#0f6b87">当前 {current.toFixed(2)} m</text>
        </g>
      )}

      {/* 高程刻度（只画短刻度，数值由水位标签给出） */}
      {Array.from({ length: 9 }).map((_, index) => {
        const elevation = lo + ((hi - lo) * index) / 8;
        const yy = y(elevation);
        return <line key={index} x1={SECTION.x1} x2={SECTION.x1 + 6} y1={yy} y2={yy} stroke="#d5dee5" />;
      })}

      {/* 区间库容：色带长度按库容比例，文字放右侧 */}
      <text x={BAND.x} y={16} fontSize={11} fill="#5b6b78">区间库容</text>
      {layerGeometry.map(({ layer, topY, bottomY }) => {
        const width = layer.value == null
          ? BAND.min
          : BAND.min + (BAND.max - BAND.min) * Math.max(0.04, layer.value / volumeMax);
        const drawY = topY ?? TOP + 6;
        const height = topY == null ? 14 : Math.max(10, bottomY - topY);
        const textY = drawY + height / 2 + 3;
        return (
          <g key={layer.key}>
            <rect x={BAND.x} y={drawY} width={width} height={height} fill={layer.value == null ? '#d9e2e8' : LAYER_COLORS[layer.key]} fillOpacity={0.62} rx={2} />
            <text x={BAND.x + width + 6} y={textY} fontSize={10} fill="#4f6270">
              {layer.label} {layer.value != null ? formatValue(layer.value, 1, '万m³') : '未配置'}
            </text>
          </g>
        );
      })}

      {currentStorage != null && (
        <text x={BAND.x} y={H - 26} fontSize={11} fill="#17323f">
          当前蓄量 {formatValue(currentStorage, 1, '万m³')}
          {diff != null ? ` · 较正常蓄水位${diff >= 0 ? '多' : '少'} ${formatValue(Math.abs(diff), 1, '万m³')}` : ''}
        </text>
      )}
      <text x={12} y={H - 8} fontSize={9} fill="#9aa9b5">断面为按坝高与特征水位生成的示意几何，不是设计断面图；库容按库容曲线内插/外推。</text>
    </svg>
  );
}
