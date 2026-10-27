import { Alert, Card, Col, Empty, Progress, Row, Space, Statistic, Table, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { Alarm, Overview } from '../../types/api';

const levelMeta: Record<number, { color: string; label: string }> = { 1: { color: 'red', label: 'Ⅰ级' }, 2: { color: 'orange', label: 'Ⅱ级' }, 3: { color: 'gold', label: 'Ⅲ级' }, 4: { color: 'blue', label: 'Ⅳ级' } };

export function OverviewPage() {
  const { siteId, site } = useSite();
  const overview = useQuery({ queryKey: ['overview', siteId], queryFn: () => api<Overview>(`/api/dashboard/overview?site_id=${siteId}`), enabled: Boolean(siteId) });
  const alarms = useQuery({ queryKey: ['overview-alarms', siteId], queryFn: () => api<Alarm[]>(`/api/alarms?site_id=${siteId}&status=open&limit=6`), enabled: Boolean(siteId) });
  if (!siteId) return <PageHeader title="总览" description="请先选择有权限的水库" />;
  if (overview.isError) return <PageHeader title="总览" description="总览数据加载失败，请刷新重试" />;
  const data = overview.data;
  const stats = data ? [
    { title: '当前水位', value: data.latest_water_level?.value ?? 0, suffix: data.latest_water_level?.unit || 'm', precision: 2, note: data.latest_water_level ? `${data.latest_water_level.station_name} · ${data.latest_water_level.ts.slice(5, 16).replace('T', ' ')}` : '暂无有效观测' },
    { title: '最新雨量', value: data.latest_rainfall?.value ?? 0, suffix: data.latest_rainfall?.unit || 'mm', precision: 1, note: data.latest_rainfall ? `${data.latest_rainfall.station_name} · ${data.latest_rainfall.ts.slice(5, 16).replace('T', ' ')}` : '暂无有效观测' },
    { title: '未闭环预警', value: data.open_alarms, suffix: '条', note: '包含未处置与已确认状态' },
    { title: '测站在线', value: data.online_station_count, suffix: `/ ${data.station_count}`, note: `在线率 ${(data.online_rate * 100).toFixed(0)}%` },
    { title: '今日观测', value: data.measurements_today, suffix: '条', note: '质量为 ok 的有效记录' },
    { title: '巡检待办', value: data.inspection_open_tasks, suffix: '项', note: `逾期 ${data.inspection_overdue_tasks} · 未闭环隐患 ${data.hazards_open}` },
  ] : [];
  return <div className="page-wrap">
    <PageHeader title="总览" description={`${site?.name || ''} · 风险与运行态势`} />
    <Row gutter={[16, 16]}>{stats.map((item) => <Col xs={24} sm={12} xl={8} xxl={4} key={item.title}><Card className="metric-card"><Statistic title={item.title} value={item.value} precision={item.precision} suffix={item.suffix} valueStyle={item.title === '未闭环预警' && item.value > 0 ? { color: '#bd3d39' } : undefined} /><Typography.Text type="secondary">{item.note}</Typography.Text></Card></Col>)}</Row>
    <Row gutter={[16, 16]} className="section-row">
      <Col xs={24} xl={15}><Card title={<Space><span>待处置预警</span><Tag color="red">{alarms.data?.length || 0} 条</Tag></Space>} extra={<Typography.Text type="secondary">未处置 ≠ 未闭环</Typography.Text>}>
        <Table rowKey="id" loading={alarms.isLoading} pagination={false} dataSource={alarms.data || []} locale={{ emptyText: <Empty description="当前没有未处置预警" /> }} columns={[{ title: '级别', dataIndex: 'level', width: 90, render: (level: number) => <Tag color={levelMeta[level]?.color}>{levelMeta[level]?.label || `${level}级`}</Tag> }, { title: '内容', dataIndex: 'message' }, { title: '时间', dataIndex: 'triggered_at', width: 150, render: (value: string) => value?.slice(5, 16).replace('T', ' ') }, { title: '状态', dataIndex: 'status', width: 90, render: () => <Tag color="error">未处置</Tag> }]} />
      </Card></Col>
      <Col xs={24} xl={9}><Card title="预警级别分布">{[1, 2, 3, 4].map((level) => { const count = data?.alarms_by_level?.[String(level)] || 0; const total = Math.max(1, ...Object.values(data?.alarms_by_level || {}).map(Number)); return <div className="level-row" key={level}><Tag color={levelMeta[level].color}>{levelMeta[level].label}</Tag><Progress percent={Math.round((count / total) * 100)} showInfo={false} strokeColor={levelMeta[level].color} /><Typography.Text strong>{count}</Typography.Text></div>; })}</Card></Col>
    </Row>
    <Alert className="boundary-note" type="info" showIcon message="数据边界" description="总览只使用平台 API 的有效观测与预警状态；未接入测站、示意场景和通知渠道会明确标注。" />
  </div>;
}
