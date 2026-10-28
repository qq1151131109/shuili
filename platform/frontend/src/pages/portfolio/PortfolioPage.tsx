import { EnvironmentOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Row, Space, Statistic, Switch, Table, Tag, Typography } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime, formatValue } from '../../utils/display';
import type { Rainfall24h } from '../../types/api';

type SiteRow = Rainfall24h & {
  site_id: number;
  site_name: string;
  region: string;
  flood_limit_level: number | null;
  station_total: number;
  station_online: number;
  online_rate: number | null;
  latest_water_level: number | null;
  latest_water_level_ts: string | null;
  open_alarms: number;
  highest_alarm_level: number | null;
  open_hazards: number;
  inspection_open: number;
  emergency_active: number;
  dispatch_open: number;
};

type MultiSite = { sites: SiteRow[]; generated_at: string };

const LEVEL_COLOR: Record<number, string> = { 1: 'red', 2: 'volcano', 3: 'gold', 4: 'blue' };

export function PortfolioPage() {
  const { setSiteId } = useSite();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [attentionOnly, setAttentionOnly] = useState(false);
  const query = useQuery({
    queryKey: ['multi-site-overview'],
    queryFn: () => api<MultiSite>('/api/dashboard/multi-site'),
    refetchInterval: 60_000,
  });

  const sites = query.data?.sites || [];
  const visible = attentionOnly
    ? sites.filter((row) => row.emergency_active > 0 || row.open_alarms > 0 || row.open_hazards > 0 || (row.online_rate ?? 1) < 1)
    : sites;
  const online = sites.reduce((sum, row) => sum + row.station_online, 0);
  const total = sites.reduce((sum, row) => sum + row.station_total, 0);
  const alarms = sites.reduce((sum, row) => sum + row.open_alarms, 0);
  const emergencies = sites.reduce((sum, row) => sum + row.emergency_active, 0);

  function enter(row: SiteRow) {
    setSiteId(row.site_id);
    navigate('/overview');
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="多库总览"
        description="按权限横向比较各水库水情、预警、应急、调度与测站在线状态"
        extra={<Space wrap>
          <Switch checked={attentionOnly} onChange={setAttentionOnly} checkedChildren="只看需关注" unCheckedChildren="全部水库" />
          <Button icon={<ReloadOutlined />} onClick={() => void qc.invalidateQueries({ queryKey: ['multi-site-overview'] })}>刷新</Button>
          <Button icon={<EnvironmentOutlined />} onClick={() => navigate('/gis')}>一张图</Button>
        </Space>}
      />

      {query.isError ? <Alert type="error" showIcon message="多库数据加载失败" description="请检查账号的水库可见范围或稍后重试。" /> : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="可见水库" value={sites.length} suffix="座" /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="测站在线" value={total ? `${online}/${total}` : '—'} suffix={total ? `（${Math.round((online / total) * 100)}%）` : undefined} valueStyle={{ fontSize: 22 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="未闭环预警" value={alarms} suffix="条" valueStyle={{ color: alarms ? '#bd3d39' : undefined }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="应急响应中" value={emergencies} suffix="起" valueStyle={{ color: emergencies ? '#bd3d39' : undefined }} /></Card></Col>
          </Row>

          {sites.length <= 1 ? (
            <Alert className="section-row" type="info" showIcon message="当前账号仅可见 1 座水库" description="多库总览用于县市管理单位横向比较；单库用户可直接从总览进入本站值班视图。" />
          ) : null}

          <Card className="section-row" size="small" title={`水库清单 ${visible.length} 座`} extra={<Typography.Text type="secondary">{query.data?.generated_at ? `更新 ${formatBusinessTime(query.data.generated_at)}` : ''}</Typography.Text>}>
            <Table
              rowKey="site_id"
              size="small"
              loading={query.isLoading}
              dataSource={visible}
              pagination={false}
              scroll={{ x: 1280 }}
              columns={[
                { title: '水库', width: 190, render: (_v, row) => <Space direction="vertical" size={0}><Typography.Text strong>{row.site_name}</Typography.Text><Typography.Text type="secondary">{row.region || '未登记地区'}</Typography.Text></Space> },
                { title: '当前水位', width: 140, render: (_v, row) => row.latest_water_level == null ? '暂无' : <Space direction="vertical" size={0}><span>{formatValue(row.latest_water_level)} m</span><Typography.Text type="secondary">{row.latest_water_level_ts ? formatBusinessTime(row.latest_water_level_ts) : ''}</Typography.Text></Space> },
                { title: '距汛限', width: 110, render: (_v, row) => { if (row.latest_water_level == null || row.flood_limit_level == null) return '—'; const gap = row.latest_water_level - row.flood_limit_level; return <Tag color={gap >= 0 ? 'error' : 'success'}>{gap >= 0 ? '超限 ' : '余 '}{Math.abs(gap).toFixed(2)} m</Tag>; } },
                { title: '24h 面雨量', dataIndex: 'rainfall_24h', width: 140, render: (value: number | null, row: SiteRow) => <span title={row.rainfall_24h_reason || `算术平均 · ${row.rainfall_24h_active_stations} 个有效雨量站`}>{value === null ? '暂无有效雨量' : `${formatValue(value, 1)} mm`}</span> },
                { title: '未闭环预警', width: 120, render: (_v, row) => row.open_alarms ? <Space size={4}><Tag color={LEVEL_COLOR[row.highest_alarm_level || 4]}>{row.open_alarms} 条</Tag></Space> : <Tag color="success">0</Tag> },
                { title: '应急响应', dataIndex: 'emergency_active', width: 100, render: (value) => value ? <Tag color="red">{value} 起</Tag> : <Tag>0</Tag> },
                { title: '执行中指令', dataIndex: 'dispatch_open', width: 110, render: (value) => value ? <Tag color="processing">{value} 条</Tag> : <Tag>0</Tag> },
                { title: '巡检待办', dataIndex: 'inspection_open', width: 90, render: (value) => value || '0' },
                { title: '未闭环隐患', dataIndex: 'open_hazards', width: 110, render: (value) => value ? <Tag color="warning">{value} 项</Tag> : <Tag>0</Tag> },
                { title: '测站在线', width: 130, render: (_v, row) => <Tag color={(row.online_rate ?? 0) >= 1 ? 'success' : (row.online_rate ?? 0) >= 0.8 ? 'warning' : 'error'}>{row.station_online}/{row.station_total} {row.online_rate == null ? '' : `(${Math.round(row.online_rate * 100)}%)`}</Tag> },
                { title: '操作', width: 90, fixed: 'right', render: (_v, row) => <Button type="link" size="small" onClick={() => enter(row)}>进入</Button> },
              ]}
              locale={{ emptyText: '没有可见水库' }}
            />
            <Typography.Paragraph type="secondary" className="boundary-note">
              预警和应急按当前未闭环状态统计；测站在线率按测站状态计算。点击“进入”会切换当前水库并打开总览。
            </Typography.Paragraph>
          </Card>
        </>
      )}
    </div>
  );
}
