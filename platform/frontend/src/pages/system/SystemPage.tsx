import { CheckCircleOutlined, ReloadOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Row, Space, Statistic, Tag, Typography } from 'antd';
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

interface Meta {
  app: string;
  version: string;
  implemented: string[];
  pending: string[];
}

export function SystemPage() {
  const { user } = useAuth();
  const { site, stations, sites } = useSite();
  const [metrics, setMetrics] = useState<string>('');
  const [metricsError, setMetricsError] = useState('');
  const health = useQuery({ queryKey: ['system-health'], queryFn: () => api<Health>('/api/health'), refetchInterval: 30_000 });
  const meta = useQuery({ queryKey: ['system-meta'], queryFn: () => api<Meta>('/api/meta') });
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
        extra={<Space><Button icon={<ReloadOutlined />} onClick={() => { void health.refetch(); void loadMetrics(); }}>刷新</Button><Button onClick={() => void loadMetrics()}>读取运行指标</Button></Space>}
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
          <Descriptions.Item label="当前账号">{user?.full_name || user?.username || '—'}（{user?.role || '—'}）</Descriptions.Item>
          <Descriptions.Item label="当前水库">{site?.name || '未选择'}</Descriptions.Item>
          <Descriptions.Item label="检查时间">{health.dataUpdatedAt ? formatBusinessTime(new Date(health.dataUpdatedAt).toISOString()) : '—'}</Descriptions.Item>
          <Descriptions.Item label="数据库类型">{health.data?.database === 'ok' ? '连接正常' : '连接异常'}</Descriptions.Item>
        </Descriptions>
      </Card>
      <Card className="section-row" title="已接入能力" extra={<Tag color="success">{meta.data?.implemented?.length || 0} 项</Tag>}>
        <Space wrap>{(meta.data?.implemented || []).map((item) => <Tag key={item}>{item}</Tag>)}</Space>
      </Card>
      <Card className="section-row" title="待外部依赖能力" extra={<Tag color="warning">{meta.data?.pending?.length || 0} 项</Tag>}>
        <Space wrap>{(meta.data?.pending || []).map((item) => <Tag key={item} color="orange">{item}</Tag>)}</Space>
        <Typography.Paragraph type="secondary" className="boundary-note">这些能力依赖真实设备、视频平台、等保测评或专业模型，未完成前不会在界面伪造结果。</Typography.Paragraph>
      </Card>
      <Card className="section-row" title="关键运行指标">
        {metricsError && <Alert type="warning" showIcon message={metricsError} />}
        {metrics ? <pre className="metrics-output">{metrics}</pre> : !metricsError && <Typography.Text type="secondary">点击“读取运行指标”查看 Prometheus 文本。</Typography.Text>}
      </Card>
    </div>
  );
}
