import { CheckCircleOutlined, ReloadOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Row, Space, Statistic, Table, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime } from '../../utils/display';

interface Health {
  status: string;
  database: string;
  app: string;
  version: string;
}

interface JobHealth {
  name: string;
  label: string;
  enabled: boolean;
  disabled_reason: string | null;
  interval_minutes: number;
  status: string;
  status_label: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  lease_alive: boolean;
  last_output_at: string | null;
  last_output_label: string | null;
  output_age_minutes: number | null;
  output_tracked: boolean;
}

interface JobsPayload {
  now: string;
  jobs: JobHealth[];
  note: string;
}

const JOB_STATUS_COLOR: Record<string, string> = { ok: 'success', stale: 'error', expired: 'error', missing: 'warning', idle: 'processing', disabled: 'default' };

interface Meta {
  app: string;
  version: string;
  implemented: string[];
  pending: string[];
}

const CAPABILITY_LABELS: Record<string, string> = {
  auth_rbac: '登录与权限',
  audit_log: '操作留痕',
  sites: '水库台账',
  stations: '测站台账',
  measurements: '监测数据',
  sl651_ingest: 'SL651 报文接入',
  bulk_ingest: '批量补传',
  alarm_engine: '预警规则引擎',
  alarm_advanced_models: '趋势/外推/复合预警',
  alarm_escalation: '预警升级叫应',
  observability_metrics: '运行指标',
  load_test_toolkit: '压力测试工具',
  secure_uploads: '附件权限控制',
  tenant_scope: '水库可见范围',
  service_leases: '任务租约',
  twin_scoped_token: '孪生临时令牌',
  sms_notification: '短信通道',
  inspection: '巡检闭环',
  inspection_offline_idempotency: '离线巡检幂等',
  station_batch_import: '测站批量导入',
  station_instruments: '仪器检定台账',
  data_quality: '数据质量',
  platform_checks: '平台自检',
  gis_layer_search: '一张图检索',
  reports: '报表导出',
  dashboard: '总览驾驶舱',
  gis_one_map: '工程一张图',
  matrix_topics: '运行管理矩阵',
  six_mechanisms: '六项机制',
  dike_topic: '堤防运管',
  asset_maintenance: '资产与管护',
  safety_appraisal: '安全鉴定',
  discharge_curve: '水位流量曲线',
  forecast_rehearsal: '闸门预演',
  knowledge_rag: '知识库检索',
  province_reporting: '省市平台上报',
  security_hardening: '安全加固',
  agent_ask_data: 'AI 问数',
  agent_skills: 'Agent 技能包',
  agent_mcp_extensions: 'Agent 扩展',
  gb28181_video: 'GB28181 视频',
  rtu_field_integration: '现场 RTU 联调',
  iotdb_timeseries: 'IoTDB 时序库',
  security_assessment: '等保测评',
  xinchuang_adaptation: '信创适配',
  ha_monitoring: '高可用监控',
  professional_flood_model: '专业洪水模型',
};

const ROLE_LABELS: Record<string, string> = {
  admin: '系统管理员',
  manager: '水库管理员',
  inspector: '巡检员',
  viewer: '查看员',
};

const capabilityLabel = (key: string) => CAPABILITY_LABELS[key] || key;

export function SystemPage() {
  const { user } = useAuth();
  const { site, stations, sites } = useSite();
  const [metrics, setMetrics] = useState<string>('');
  const [metricsError, setMetricsError] = useState('');
  const health = useQuery({ queryKey: ['system-health'], queryFn: () => api<Health>('/api/health'), refetchInterval: 30_000 });
  const meta = useQuery({ queryKey: ['system-meta'], queryFn: () => api<Meta>('/api/meta') });
  const jobs = useQuery({ queryKey: ['system-jobs'], queryFn: () => api<JobsPayload>('/api/system/jobs'), refetchInterval: 60_000 });
  const online = stations.filter((station) => station.status === 'online').length;

  async function loadMetrics() {
    setMetricsError('');
    try {
      const response = await fetch('/api/metrics');
      const text = await response.text();
      if (!response.ok) {
        setMetrics('');
        setMetricsError(response.status === 403 ? '指标端点未开放：请配置 METRICS_TOKEN 后使用令牌访问。' : `指标读取失败（${response.status}）`);
        return;
      }
      setMetrics(text.split('\n').filter((line) => line && !line.startsWith('#')).slice(0, 80).join('\n'));
    } catch (error) {
      setMetricsError(error instanceof Error ? error.message : '指标读取失败');
    }
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="系统状态"
        description="版本、数据库、接入规模与运行指标；用于现场排障和交付验收"
        extra={<Space><Button icon={<ReloadOutlined />} onClick={() => { void health.refetch(); void jobs.refetch(); void loadMetrics(); }}>刷新</Button><Button onClick={() => void loadMetrics()}>读取运行指标</Button></Space>}
      />
      {health.isError && <Alert className="section-row" type="error" showIcon message="健康检查失败" description={health.error instanceof Error ? health.error.message : '服务不可达'} />}
      <Row gutter={[16, 16]}>
        <Col xs={24} md={12} xl={6}><Card><Statistic title="服务状态" value={health.data?.status === 'ok' ? '正常' : health.data?.status === 'degraded' ? '降级' : '未知'} prefix={health.data?.status === 'ok' ? <CheckCircleOutlined style={{ color: '#1f9d63' }} /> : <WarningOutlined style={{ color: '#c98a00' }} />} /></Card></Col>
        <Col xs={24} md={12} xl={6}><Card><Statistic title="数据库" value={health.data?.database === 'ok' ? '可用' : '异常'} /></Card></Col>
        <Col xs={24} md={12} xl={6}><Card><Statistic title="可见水库" value={sites.length} suffix="座" /></Card></Col>
        <Col xs={24} md={12} xl={6}><Card><Statistic title="当前水库在线测站" value={`${online}/${stations.length}`} /></Card></Col>
      </Row>
      <Card className="section-row" title="运行信息">
        <Descriptions column={{ xs: 1, md: 2 }} size="small" bordered>
          <Descriptions.Item label="平台名称">{health.data?.app || meta.data?.app || '—'}</Descriptions.Item>
          <Descriptions.Item label="版本">{health.data?.version || meta.data?.version || '—'}</Descriptions.Item>
          <Descriptions.Item label="当前账号">{user?.full_name || user?.username || '—'}{(() => { const roleLabel = ROLE_LABELS[user?.role || ''] || user?.role || ''; return roleLabel && roleLabel !== user?.full_name ? `（${roleLabel}）` : ''; })()}</Descriptions.Item>
          <Descriptions.Item label="当前水库">{site?.name || '未选择'}</Descriptions.Item>
          <Descriptions.Item label="检查时间">{health.dataUpdatedAt ? formatBusinessTime(new Date(health.dataUpdatedAt).toISOString()) : '—'}</Descriptions.Item>
          <Descriptions.Item label="数据库类型">{health.data?.database === 'ok' ? '连接正常' : '连接异常'}</Descriptions.Item>
        </Descriptions>
      </Card>
      <Card
        className="section-row"
        title="后台任务"
        extra={<Space wrap>{jobs.data && <Typography.Text type="secondary">检查时间 {formatBusinessTime(jobs.data.now)}</Typography.Text>}{jobs.data?.jobs.some((job) => ['stale', 'expired', 'missing'].includes(job.status)) && <Tag color="error">有任务需要处理</Tag>}</Space>}
      >
        {jobs.isError ? <Alert type="error" showIcon message="后台任务状态读取失败" description={jobs.error instanceof Error ? jobs.error.message : '请求失败'} /> : (
          <>
            <Table<JobHealth>
              rowKey="name"
              size="small"
              loading={jobs.isLoading}
              pagination={false}
              dataSource={jobs.data?.jobs || []}
              locale={{ emptyText: '未登记后台任务' }}
              columns={[
                { title: '任务', dataIndex: 'label', width: 140 },
                { title: '状态', dataIndex: 'status_label', width: 170, render: (value: string, row) => <Tag color={JOB_STATUS_COLOR[row.status] || 'default'}>{value}</Tag> },
                { title: '执行周期', dataIndex: 'interval_minutes', width: 110, render: (value: number) => `每 ${value} 分钟` },
                { title: '最近产出', dataIndex: 'last_output_at', width: 190, render: (value: string | null, row) => {
                  if (!row.output_tracked) return <Typography.Text type="secondary">未在本地留痕</Typography.Text>;
                  if (!value) return <Typography.Text type="secondary">尚无产出记录</Typography.Text>;
                  return `${formatBusinessTime(value)}（${row.output_age_minutes} 分钟前）`;
                } },
                { title: '租约到期', dataIndex: 'lease_expires_at', width: 190, render: (value: string | null, row) => value ? <Space size={4}><span>{formatBusinessTime(value)}</span>{row.lease_alive ? <Tag color="success">续租中</Tag> : <Tag>已过期</Tag>}</Space> : <Typography.Text type="secondary">未持有</Typography.Text> },
                { title: '说明', render: (_value: unknown, row) => row.disabled_reason || (row.status === 'stale' ? '循环仍在续租，但没有新的产出留痕，检查任务日志' : '—') },
              ]}
            />
            <Typography.Paragraph type="secondary" className="boundary-note">{jobs.data?.note || '租约表示循环进程是否还在续租；产出时间来自各任务自己的留痕表。'}</Typography.Paragraph>
          </>
        )}
      </Card>
      <Card className="section-row" title="已接入能力" extra={<Tag color="success">{meta.data?.implemented?.length || 0} 项</Tag>}>
        <Space wrap>{(meta.data?.implemented || []).map((item) => <Tag key={item} title={item}>{capabilityLabel(item)}</Tag>)}</Space>
      </Card>
      <Card className="section-row" title="待外部依赖能力" extra={<Tag color="warning">{meta.data?.pending?.length || 0} 项</Tag>}>
        <Space wrap>{(meta.data?.pending || []).map((item) => <Tag key={item} color="orange" title={item}>{capabilityLabel(item)}</Tag>)}</Space>
      </Card>
      <Card className="section-row" title="关键运行指标">
        {metricsError && <Alert type="warning" showIcon message={metricsError} />}
        {metrics ? <pre className="metrics-output">{metrics}</pre> : !metricsError && <Typography.Text type="secondary">点击“读取运行指标”查看 Prometheus 文本。</Typography.Text>}
      </Card>
    </div>
  );
}
