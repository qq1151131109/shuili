import { RightOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useSite } from '../sites/SiteProvider';
import type { Overview } from '../types/api';

type PipelineForecast = {
  configured?: boolean;
  warning?: string;
  summary?: { max_level?: number; time_to_flood_limit_h?: number | null };
};

type PipelineGate = {
  configured: boolean;
  value?: number | null;
  unit?: string;
  warning?: string;
};

const ALARM_LEVEL_LABEL: Record<string, string> = { '1': 'Ⅰ级', '2': 'Ⅱ级', '3': 'Ⅲ级', '4': 'Ⅳ级' };

function highestAlarmLevel(byLevel?: Record<string, number>): number | null {
  if (!byLevel) return null;
  const levels = Object.entries(byLevel).filter(([, count]) => count > 0).map(([level]) => Number(level)).filter(Number.isFinite);
  return levels.length ? Math.min(...levels) : null;
}

type Stage = {
  key: string;
  label: string;
  link: string;
  linkLabel: string;
  main: string;
  sub: string;
  tone?: 'danger' | 'warn';
};

/** 防汛决策主线：监测→预报→预警→调度→反馈，每环显示当前状态，点击进入对应模块。数据未接入时如实标注。 */
export function DecisionPipeline({ data, floodLimit }: { data: Overview | undefined; floodLimit: number | null }) {
  const { siteId } = useSite();
  const navigate = useNavigate();
  const forecast = useQuery({
    queryKey: ['pipeline-forecast', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<PipelineForecast>(`/api/forecast/reservoir?site_id=${siteId}&hours=24&use_forecast_rain=true`),
  });
  const gate = useQuery({
    queryKey: ['pipeline-gate', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<PipelineGate>(`/api/ops/gate?site_id=${siteId}`),
  });

  const water = data?.latest_water_level?.value ?? null;
  const rain = data?.rainfall_24h ?? null;
  const waterSub = floodLimit !== null && water !== null
    ? (water >= floodLimit ? `已超汛限 ${(water - floodLimit).toFixed(2)} m` : `距汛限 ${(floodLimit - water).toFixed(2)} m`)
    : '汛限未登记';
  const peak = forecast.data?.summary?.max_level;
  const peakSub = !forecast.data
    ? '预报加载中'
    : forecast.data.configured === false
      ? (forecast.data.warning || '预报面雨量未配置')
      : peak === undefined
        ? '暂无预报结果'
        : floodLimit !== null
          ? (peak >= floodLimit ? `未来24h超汛限，至 ${peak.toFixed(2)} m` : `未来24h峰值不超汛限`)
          : `未来24h峰值 ${peak.toFixed(2)} m`;
  const alarmCount = data?.open_alarms ?? 0;
  const alarmLevel = highestAlarmLevel(data?.alarms_by_level);
  const gateReady = gate.data?.configured && gate.data.value != null && Number.isFinite(gate.data.value);

  const stages: Stage[] = [
    {
      key: 'monitor', label: '监测', link: '/monitoring/rain', linkLabel: '水情监测',
      main: water !== null ? `${water.toFixed(2)} m` : '暂无数据',
      sub: `${waterSub}${rain !== null ? ` · 24h 雨量 ${rain.toFixed(1)} mm` : ''}`,
      tone: water !== null && floodLimit !== null && water >= floodLimit ? 'danger' : undefined,
    },
    {
      key: 'forecast', label: '预报', link: '/forecast', linkLabel: '水情预报',
      main: peak !== undefined ? `${peak.toFixed(2)} m` : forecast.data?.configured === false ? '未配置' : '暂无数据',
      sub: peakSub,
      tone: peak !== undefined && floodLimit !== null && peak >= floodLimit ? 'warn' : undefined,
    },
    {
      key: 'alarm', label: '预警', link: '/alarms?status=open,acked', linkLabel: '实时预警',
      main: alarmCount ? `${alarmCount} 条` : '无预警',
      sub: alarmCount ? `最高 ${ALARM_LEVEL_LABEL[String(alarmLevel)] || `${alarmLevel}级`} · 待处置闭环` : '当前没有未闭环预警',
      tone: alarmCount ? (alarmLevel !== null && alarmLevel <= 2 ? 'danger' : 'warn') : undefined,
    },
    {
      key: 'dispatch', label: '调度', link: '/dispatch', linkLabel: '防汛调度',
      main: gateReady ? `${gate.data!.value!.toFixed(1)} ${gate.data!.unit || 'm'}` : gate.data ? '未配置' : '加载中',
      sub: gateReady ? '闸门当前开度' : (gate.data?.warning || '闸门测站未接入'),
    },
    {
      key: 'feedback', label: '反馈', link: '/inspection?task=active', linkLabel: '巡检',
      main: data ? `${data.inspection_open_tasks} 待办` : '暂无数据',
      sub: data ? `未闭环隐患 ${data.hazards_open} · 逾期任务 ${data.inspection_overdue_tasks}` : '巡检数据加载中',
      tone: data && data.inspection_overdue_tasks > 0 ? 'warn' : undefined,
    },
  ];

  return (
    <section className="decision-pipeline-wrap" aria-label="防汛决策主线">
      <div className="decision-pipeline-title">防汛决策主线 <span>每一环显示当前状态，点击进入对应模块</span></div>
      <div className="decision-pipeline">
        {stages.map((stage, index) => (
          <div className="decision-pipeline-cell" key={stage.key}>
            {index > 0 && <RightOutlined className="decision-arrow" aria-hidden="true" />}
            <button type="button" className={`decision-stage${stage.tone ? ` ${stage.tone}` : ''}`} onClick={() => navigate(stage.link)} title={`进入${stage.linkLabel}`}>
              <span className="decision-stage-head">{stage.label}<em>{stage.linkLabel} ›</em></span>
              <strong className="decision-stage-main">{stage.main}</strong>
              <span className="decision-stage-sub">{stage.sub}</span>
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
