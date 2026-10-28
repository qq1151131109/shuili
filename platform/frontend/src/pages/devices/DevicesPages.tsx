import { Alert, Button, Card, Col, Empty, Row, Space, Statistic, Table, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { Asset, Station } from '../../types/api';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';

type IngestBatch = {
  id: number;
  batch_id: string;
  site_id: number;
  station_id: number;
  source: string;
  accepted: number;
  duplicates: number;
  rejected: number;
  first_ts: string | null;
  last_ts: string | null;
  created_at: string;
};

type VideoChannel = {
  id: number;
  code: string;
  name: string;
  source_type: string;
  status: string;
  ptz_supported: boolean;
  presets: Array<Record<string, unknown>>;
  last_frame_at: string | null;
};

const CHANNEL_STATUS: Record<string, { text: string; color: string }> = {
  not_configured: { text: '未接入', color: 'default' },
  online: { text: '在线', color: 'success' },
  offline: { text: '离线', color: 'error' },
  frozen: { text: '画面冻结', color: 'warning' },
};

const SOURCE_TYPE: Record<string, string> = {
  gb28181: 'GB28181', onvif: 'ONVIF', rtsp: 'RTSP', sample: '离线样图', not_configured: '未配置',
};

function stationsById(stations: Station[] | undefined): Map<number, Station> {
  return new Map((stations || []).map((station) => [station.id, station]));
}

export function DevicesPage() {
  const { siteId } = useSite();
  const assets = useQuery({
    queryKey: ['devices-assets', siteId],
    queryFn: () => api<Asset[]>(`/api/ops/assets?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const stations = useQuery({
    queryKey: ['devices-stations', siteId],
    queryFn: () => api<Station[]>(`/api/stations?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const online = (stations.data || []).filter((station) => station.online || station.status === 'online').length;
  const soon = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  const due = (assets.data || []).filter((asset) => asset.next_check_at && new Date(asset.next_check_at) <= soon).length;

  return (
    <div className="page-wrap">
      <PageHeader title="设备运行监控" description="测站在线状态与资产巡检到期情况。" />
      <Row gutter={[12, 12]}>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="工程资产" value={assets.data?.length || 0} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="测站总数" value={stations.data?.length || 0} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="在线测站" value={online} suffix={`/ ${stations.data?.length || 0}`} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="30 天内到期检查" value={due} /></Card></Col>
      </Row>
      {assets.isError ? <Alert className="section-row" type="error" showIcon message="资产加载失败" /> : (
        <Card size="small" title={`工程资产 ${assets.data?.length || 0} 项`} className="section-row">
          <Table
            rowKey="id"
            size="small"
            loading={assets.isLoading}
            dataSource={assets.data || []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: 900 }}
            columns={[
              { title: '资产', dataIndex: 'name', render: (value, row) => <Space direction="vertical" size={0}><span>{value}</span><Typography.Text type="secondary">{row.code}</Typography.Text></Space> },
              { title: '类别', dataIndex: 'category', width: 100, render: (value) => enumLabel(value) },
              { title: '状态', dataIndex: 'status', width: 100, render: (value) => <Tag>{enumLabel(value)}</Tag> },
              { title: '位置', dataIndex: 'location', render: (value) => value || '—' },
              { title: '责任人', dataIndex: 'responsible', width: 110, render: (value) => value || '—' },
              { title: '下次检查', dataIndex: 'next_check_at', width: 165, render: (value) => value ? formatBusinessTime(value) : '未安排' },
            ]}
            locale={{ emptyText: '尚未登记工程资产' }}
          />
        </Card>
      )}
    </div>
  );
}

export function StationsPage() {
  const { siteId } = useSite();
  const stations = useQuery({
    queryKey: ['devices-stations', siteId],
    queryFn: () => api<Station[]>(`/api/stations?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  return (
    <div className="page-wrap">
      <PageHeader title="测站管理" description="测站编码、监测指标、量程与最近上报时间。" />
      {stations.isError ? <Alert type="error" showIcon message="测站加载失败" /> : (
        <Card size="small" title={`测站 ${stations.data?.length || 0} 个`}>
          <Table
            rowKey="id"
            size="small"
            loading={stations.isLoading}
            dataSource={stations.data || []}
            pagination={{ pageSize: 12, hideOnSinglePage: true }}
            scroll={{ x: 1000 }}
            columns={[
              { title: '编码', dataIndex: 'code', width: 130 },
              { title: '名称', dataIndex: 'name', width: 160 },
              { title: '监测指标', dataIndex: 'metric', width: 110, render: (value, row) => enumLabel(row.metric_label || value) },
              { title: '单位', dataIndex: 'unit', width: 80, render: (value) => value || '—' },
              { title: '量程', width: 130, render: (_v, row) => row.range_min == null && row.range_max == null ? '—' : `${formatValue(row.range_min, 2)} ~ ${formatValue(row.range_max, 2)}` },
              { title: '状态', dataIndex: 'status', width: 90, render: (value, row) => <Tag color={row.online || value === 'online' ? 'success' : 'default'}>{row.online || value === 'online' ? '在线' : '离线'}</Tag> },
              { title: '最近上报', dataIndex: 'last_seen_at', width: 150, render: (value) => value ? formatBusinessTime(value) : '无' },
              { title: '安装日期', dataIndex: 'install_date', width: 120, render: (value) => value ? formatBusinessTime(value) : '—' },
            ]}
            locale={{ emptyText: '尚未登记测站' }}
          />
        </Card>
      )}
    </div>
  );
}

function batchSummary(rows: IngestBatch[]) {
  return rows.reduce((acc, row) => ({
    accepted: acc.accepted + row.accepted,
    duplicates: acc.duplicates + row.duplicates,
    rejected: acc.rejected + row.rejected,
  }), { accepted: 0, duplicates: 0, rejected: 0 });
}

export function ReportingPage() {
  const { siteId } = useSite();
  const batches = useQuery({
    queryKey: ['ingest-batches', siteId],
    queryFn: () => api<IngestBatch[]>(`/api/ingest/batches?site_id=${siteId}&limit=200`),
    enabled: Boolean(siteId),
  });
  const stations = useQuery({
    queryKey: ['devices-stations', siteId],
    queryFn: () => api<Station[]>(`/api/stations?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const names = stationsById(stations.data);
  const rows = batches.data || [];
  const sum = batchSummary(rows);
  return (
    <div className="page-wrap">
      <PageHeader title="监测信息报送" description="按批次统计接收、重复与拦截数量；原始报文在报文查询中查看。" />
      <Row gutter={[12, 12]}>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="报送批次" value={rows.length} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="接收" value={sum.accepted} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="重复" value={sum.duplicates} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="拦截" value={sum.rejected} /></Card></Col>
      </Row>
      {batches.isError ? <Alert className="section-row" type="error" showIcon message="报送批次加载失败" /> : (
        <Card size="small" title="批次列表" className="section-row">
          <Table
            rowKey="id"
            size="small"
            loading={batches.isLoading}
            dataSource={rows}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: 1000 }}
            columns={[
              { title: '批次号', dataIndex: 'batch_id', width: 190 },
              { title: '来源', dataIndex: 'source', width: 110, render: (value) => enumLabel(value) },
              { title: '测站', dataIndex: 'station_id', width: 160, render: (value) => names.get(value)?.name || `#${value}` },
              { title: '接收', dataIndex: 'accepted', width: 80 },
              { title: '重复', dataIndex: 'duplicates', width: 80 },
              { title: '拦截', dataIndex: 'rejected', width: 80 },
              { title: '数据时间', width: 230, render: (_v, row) => row.first_ts ? `${formatBusinessTime(row.first_ts)} ~ ${formatBusinessTime(row.last_ts)}` : '—' },
              { title: '接收时间', dataIndex: 'created_at', width: 150, render: (value) => formatBusinessTime(value) },
            ]}
            locale={{ emptyText: '尚无监测信息报送批次' }}
          />
        </Card>
      )}
    </div>
  );
}

export function RejectedPage() {
  const { siteId } = useSite();
  const batches = useQuery({
    queryKey: ['ingest-batches', siteId],
    queryFn: () => api<IngestBatch[]>(`/api/ingest/batches?site_id=${siteId}&limit=200`),
    enabled: Boolean(siteId),
  });
  const rows = (batches.data || []).filter((row) => row.rejected > 0);
  const total = rows.reduce((sum, row) => sum + row.rejected, 0);
  return (
    <div className="page-wrap">
      <PageHeader title="拦截数据" description="只统计被拦截的记录数；平台不保存被拒绝的原始报文。" extra={<Tag>{`累计拦截 ${total} 条`}</Tag>} />
      {batches.isError ? <Alert type="error" showIcon message="拦截记录加载失败" /> : (
        <Card size="small" title={`含拦截的批次 ${rows.length} 个`}>
          <Table
            rowKey="id"
            size="small"
            loading={batches.isLoading}
            dataSource={rows}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            columns={[
              { title: '批次号', dataIndex: 'batch_id', width: 200 },
              { title: '来源', dataIndex: 'source', width: 120, render: (value) => enumLabel(value) },
              { title: '拦截条数', dataIndex: 'rejected', width: 110 },
              { title: '接收条数', dataIndex: 'accepted', width: 110 },
              { title: '接收时间', dataIndex: 'created_at', width: 160, render: (value) => formatBusinessTime(value) },
            ]}
            locale={{ emptyText: '没有拦截记录' }}
          />
        </Card>
      )}
    </div>
  );
}

export function VideoChannelsPage() {
  const { siteId } = useSite();
  const navigate = useNavigate();
  const channels = useQuery({
    queryKey: ['video-channels', siteId],
    queryFn: () => api<VideoChannel[]>(`/api/video-gauge/channels?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  return (
    <div className="page-wrap">
      <PageHeader
        title="视频通道"
        description="摄像机通道、接入方式与云台能力；实时调阅需 GB28181/WVP 或 ONVIF 接入。"
        extra={<Button onClick={() => navigate('/video-gauge')}>视频水尺</Button>}
      />
      {channels.isError ? <Alert type="error" showIcon message="视频通道加载失败" /> : (
        <Card size="small" title={`通道 ${channels.data?.length || 0} 个`}>
          <Table
            rowKey="id"
            size="small"
            loading={channels.isLoading}
            dataSource={channels.data || []}
            pagination={false}
            columns={[
              { title: '通道', dataIndex: 'name', render: (value, row) => <Space direction="vertical" size={0}><span>{value}</span><Typography.Text type="secondary">{row.code}</Typography.Text></Space> },
              { title: '来源', dataIndex: 'source_type', width: 120, render: (value) => SOURCE_TYPE[value] || value },
              { title: '状态', dataIndex: 'status', width: 100, render: (value) => <Tag color={CHANNEL_STATUS[value]?.color}>{CHANNEL_STATUS[value]?.text || value}</Tag> },
              { title: '云台 / 预置位', width: 150, render: (_v, row) => row.ptz_supported ? `支持 · ${row.presets.length} 个预置位` : '不支持' },
              { title: '最近画面', dataIndex: 'last_frame_at', width: 160, render: (value) => value ? formatBusinessTime(value) : '无' },
            ]}
            locale={{ emptyText: <Empty description="尚未登记视频通道" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          />
        </Card>
      )}
    </div>
  );
}
