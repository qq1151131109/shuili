import { Empty, Typography } from 'antd';
import type { InspectionPoint, InspectionRecord } from '../../types/api';
import { haversineKm } from './offline';

interface Props {
  records: InspectionRecord[];
  points: InspectionPoint[];
}

export function InspectionTrack({ records, points }: Props) {
  const located = records
    .filter((record) => Number.isFinite(record.lon) && Number.isFinite(record.lat))
    .slice()
    .sort((a, b) => new Date(a.recorded_at).getTime() - new Date(b.recorded_at).getTime());

  if (located.length === 0) {
    return <Empty description="暂无带坐标的巡查记录。移动端授权定位后，提交记录会自动保存坐标并在此还原轨迹。" />;
  }

  const width = 640;
  const height = 190;
  const pad = 26;
  const lons = located.map((record) => Number(record.lon));
  const lats = located.map((record) => Number(record.lat));
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const spanLon = maxLon - minLon || 1e-6;
  const spanLat = maxLat - minLat || 1e-6;
  const x = (lon: number) => pad + ((lon - minLon) / spanLon) * (width - pad * 2);
  const y = (lat: number) => height - pad - ((lat - minLat) / spanLat) * (height - pad * 2);
  const path = located
    .map((record, index) => `${index ? 'L' : 'M'}${x(Number(record.lon)).toFixed(1)},${y(Number(record.lat)).toFixed(1)}`)
    .join(' ');
  const trackKm = located.slice(1).reduce((sum, record, index) => {
    const previous = located[index];
    return sum + haversineKm(
      { lon: Number(previous.lon), lat: Number(previous.lat) },
      { lon: Number(record.lon), lat: Number(record.lat) },
    );
  }, 0);
  const minutes = Math.max(
    0,
    Math.round((new Date(located[located.length - 1].recorded_at).getTime() - new Date(located[0].recorded_at).getTime()) / 60000),
  );
  const abnormal = located.filter((record) => record.status !== 'normal').length;

  return (
    <div>
      <svg className="inspection-track" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="巡查轨迹">
        <rect x={pad} y={pad} width={width - pad * 2} height={height - pad * 2} fill="#f8fafc" stroke="#e3e9ef" />
        <path
          d={path}
          fill="none"
          stroke="#127a9c"
          strokeWidth={2.2}
          strokeDasharray={located.length > 1 ? undefined : '4 4'}
        />
        {located.map((record, index) => (
          <circle
            key={`${record.id}-${index}`}
            cx={x(Number(record.lon)).toFixed(1)}
            cy={y(Number(record.lat)).toFixed(1)}
            r={index === 0 || index === located.length - 1 ? 5 : 3.2}
            fill={record.status === 'normal' ? '#1f9d63' : '#c9403a'}
            stroke="#fff"
            strokeWidth={1.5}
          >
            <title>{`${points.find((point) => point.id === record.point_id)?.name || '巡检点'} ${record.recorded_at}`}</title>
          </circle>
        ))}
        <text x={pad} y={height - 6} fill="#8b9aa7" fontSize={10}>轨迹按巡查点坐标绘制，非 GIS 底图</text>
      </svg>
      <div className="track-stats">
        <div><span>轨迹点</span><strong>{located.length}</strong></div>
        <div><span>累计里程</span><strong>{trackKm.toFixed(2)}<small> km</small></strong></div>
        <div><span>时间跨度</span><strong>{minutes}<small> 分钟</small></strong></div>
        <div><span>异常点</span><strong className={abnormal ? 'danger-text' : ''}>{abnormal}</strong></div>
      </div>
      <Typography.Paragraph type="secondary" className="boundary-note">
        轨迹仅用于巡查过程佐证；未取得定位授权的记录不计入轨迹。
      </Typography.Paragraph>
    </div>
  );
}
