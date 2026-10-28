import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Empty, Row, Statistic, Table, Tag, Typography, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { ModulePlaceholder } from '../../components/ModulePlaceholder';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';

type GateState = {
  configured: boolean;
  station_id?: number;
  station_name?: string;
  unit?: string;
  value?: number | null;
  ts?: string | null;
  source?: string;
  warning?: string;
};

type MeasurementRow = { id: number; ts: string; value: number; quality: string; source: string };

type QualityIssue = {
  measurement_id: number;
  station_id: number;
  station_name: string;
  metric: string;
  ts: string;
  value: number;
  quality: string;
  note: string;
  updated_by: string;
  updated_at: string | null;
};

const QUALITY_TAG: Record<string, { text: string; color: string }> = {
  ok: { text: '正常', color: 'success' },
  suspect: { text: '可疑', color: 'warning' },
  bad: { text: '错误', color: 'error' },
};

export function GatePage() {
  const { siteId } = useSite();
  const gate = useQuery({
    queryKey: ['gate-state', siteId],
    queryFn: () => api<GateState>(`/api/ops/gate?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const gateStationId = gate.data?.configured ? gate.data.station_id : undefined;
  const series = useQuery({
    queryKey: ['gate-series', siteId, gateStationId],
    queryFn: () => api<MeasurementRow[]>(`/api/measurements?station_id=${gateStationId}&metric=gate&limit=50`),
    enabled: Boolean(gateStationId),
  });

  return (
    <div className="page-wrap">
      <PageHeader title="工情监测" description="闸门开度与启闭状态；启闭记录和操作票暂未接入。" />
      {gate.isError ? <Alert type="error" showIcon message="闸门状态加载失败" /> : !gate.data ? null : !gate.data.configured ? (
        <Card size="small"><Empty description={gate.data.warning || '未接入闸门开度测点'} /></Card>
      ) : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="当前开度" value={formatValue(gate.data.value, 1, gate.data.unit)} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="采集时间" value={formatBusinessTime(gate.data.ts)} valueStyle={{ fontSize: 18 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="数据来源" value={enumLabel(gate.data.source) || '—'} valueStyle={{ fontSize: 18 }} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="闸门测点" value={gate.data.station_name || '—'} valueStyle={{ fontSize: 18 }} /></Card></Col>
          </Row>
          <Card size="small" title="开度过程" className="section-row">
            <Table
              rowKey="id"
              size="small"
              loading={series.isLoading}
              dataSource={series.data || []}
              pagination={{ pageSize: 8, hideOnSinglePage: true }}
              columns={[
                { title: '时间', dataIndex: 'ts', render: (value) => formatBusinessTime(value) },
                { title: '开度', dataIndex: 'value', render: (value) => formatValue(value, 1, gate.data.unit) },
                { title: '质量', dataIndex: 'quality', width: 100, render: (value) => <Tag color={QUALITY_TAG[value]?.color}>{QUALITY_TAG[value]?.text || value}</Tag> },
                { title: '来源', dataIndex: 'source', width: 120, render: (value) => enumLabel(value) },
              ]}
              locale={{ emptyText: '暂无闸门开度观测' }}
            />
          </Card>
          <Card size="small" title="启闭记录" className="section-row">
            <Empty description="尚未接入闸门启闭记录与操作票" image={Empty.PRESENTED_IMAGE_SIMPLE} />
          </Card>
        </>
      )}
    </div>
  );
}

export function WeatherPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '气象监测',
        summary: '气温、降水、风速风向与雷达回波；当前未接入气象数据源。',
        status: '未接入',
        items: [
          { name: '站点气象（气温、湿度、风速风向、气压）', source: '气象站 / 气象部门接口', status: '未接入' },
          { name: '面雨量与雷达回波', source: '气象部门数据接口', status: '未接入' },
          { name: '气象预警信号', source: '气象预警发布接口', status: '未接入' },
          { name: '短期与中期天气预报', source: '气象部门预报接口', status: '未接入' },
        ],
        related: [{ label: '水情监测', path: '/monitoring/rain' }, { label: '水情预报', path: '/forecast' }],
      }}
    />
  );
}

export function TermitePage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '白蚁危害监测',
        summary: '白蚁监测桩、诱杀装置与检查记录；当前只有资产台账，没有监测数据。',
        status: '未接入',
        items: [
          { name: '白蚁监测桩状态', source: '白蚁监测设备', status: '未接入' },
          { name: '诱杀装置与用药记录', source: '现场防治记录', status: '未录入' },
          { name: '危害等级与处理', source: '安全监测 / 巡检', status: '未配置' },
        ],
        related: [{ label: '安全监测', path: '/monitoring/safety' }, { label: '设备运行监控', path: '/devices' }],
      }}
    />
  );
}

export function IntrusionPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '入侵检测告警',
        summary: '摄像机智能分析的人员闯入、越界与徘徊告警；当前视频只做水位识别，未接入智能分析。',
        status: '未接入',
        items: [
          { name: '人员闯入 / 越界告警', source: '视频智能分析', status: '未接入' },
          { name: '告警抓拍与录像片段', source: '视频平台 / 录像存储', status: '未接入' },
          { name: '告警联动与处置', source: '预警 / 值班处置', status: '未配置' },
        ],
        related: [{ label: '视频水尺', path: '/video-gauge' }, { label: '预警', path: '/alarms' }],
      }}
    />
  );
}


export function QualityPage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canScan = user?.role !== 'viewer';
  const issues = useQuery({
    queryKey: ['quality-issues', siteId],
    queryFn: () => api<QualityIssue[]>(`/api/quality/issues?site_id=${siteId}&limit=300`),
    enabled: Boolean(siteId),
  });
  const scan = useMutation({
    mutationFn: () => api<{ scanned: number; issue_count: number }>(`/api/quality/scan?site_id=${siteId}&hours=24`, { method: 'POST' }),
    onSuccess: async (result) => {
      message.success(`扫描 ${result.scanned} 条观测，发现 ${result.issue_count} 条异常`);
      await qc.invalidateQueries({ queryKey: ['quality-issues', siteId] });
      await issues.refetch();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '扫描失败'),
  });

  return (
    <div className="page-wrap">
      <PageHeader
        title="数据质量"
        description="缺报、突跳、不变与量程越界的扫描结果；只列出平台实际标记的观测。"
        extra={<Button icon={<ReloadOutlined />} loading={scan.isPending} disabled={!canScan || !siteId} onClick={() => scan.mutate()}>运行扫描</Button>}
      />
      {issues.isError ? <Alert type="error" showIcon message="质量记录加载失败" /> : (
        <Card size="small" title={`异常观测 ${issues.data?.length || 0} 条`}>
          <Table
            rowKey="measurement_id"
            size="small"
            loading={issues.isLoading}
            dataSource={issues.data || []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            columns={[
              { title: '时间', dataIndex: 'ts', width: 150, render: (value) => formatBusinessTime(value) },
              { title: '测站', dataIndex: 'station_name' },
              { title: '指标', dataIndex: 'metric', width: 100, render: (value) => enumLabel(value) },
              { title: '数值', dataIndex: 'value', width: 110, render: (value) => formatValue(value, 3) },
              { title: '质量', dataIndex: 'quality', width: 90, render: (value) => <Tag color={QUALITY_TAG[value]?.color}>{QUALITY_TAG[value]?.text || value}</Tag> },
              { title: '原因', dataIndex: 'note', render: (value) => value || '—' },
              { title: '处理人', dataIndex: 'updated_by', width: 110, render: (value) => value || '—' },
              { title: '处理时间', dataIndex: 'updated_at', width: 160, render: (value) => value ? formatBusinessTime(value) : '—' },
            ]}
            locale={{ emptyText: '当前没有质量异常记录' }}
          />
          <Descriptions size="small" column={1} className="section-row">
            <Descriptions.Item label="扫描规则">
              <Typography.Text type="secondary">量程越界；非雨量指标相邻值突跳（6×MAD 或量程 8%）；非雨量指标连续 6 点不变。</Typography.Text>
            </Descriptions.Item>
          </Descriptions>
        </Card>
      )}
    </div>
  );
}
