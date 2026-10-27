import { Alert, Card, Col, Collapse, Descriptions, Empty, List, Row, Space, Statistic, Tabs, Tag, Typography } from 'antd';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { fieldLabel, formatBusinessTime, formatSummaryValue } from '../../utils/display';

type MatrixRecord = Record<string, unknown>;

interface MatrixResponse {
  summary?: MatrixRecord;
  siquan?: MatrixRecord;
  sizhi?: MatrixRecord;
  siyu?: MatrixRecord;
  siguan?: MatrixRecord;
  mechanisms?: unknown[];
  gaps?: string[];
}

const CORE_KPIS = [
  'station_total',
  'station_online',
  'online_rate',
  'measurement_24h',
  'alarm_open',
  'hazard_open',
  'inspection_open',
  'dike_segments',
] as const;

const SECTIONS = [
  { key: 'siquan', label: '四全' },
  { key: 'sizhi', label: '四制' },
  { key: 'siyu', label: '四预' },
  { key: 'siguan', label: '四管' },
] as const;

function isRecord(value: unknown): value is MatrixRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value).replace(/\b(water_level_down|water_level|rainfall|piezometer|gnss|video|gate)\b/g, (code) => ({water_level_down:'下游水位',water_level:'水位',rainfall:'雨量',piezometer:'渗压',gnss:'卫星变形监测',video:'视频',gate:'闸门'}[code] || code));
  return formatSummaryValue(value);
}

function statusTag(status: unknown): ReactNode {
  const value = typeof status === 'string' ? status : 'partial';
  const color = value === 'ok' ? 'success' : value === 'gap' ? 'error' : 'warning';
  return <Tag color={color}>{fieldLabel(value)}</Tag>;
}

function matrixDescription(value: unknown): ReactNode {
  if (Array.isArray(value)) {
    return <List size="small" dataSource={value} locale={{ emptyText: '暂无记录' }} renderItem={(entry, index) => {
      if (!isRecord(entry)) return <List.Item key={index}>{textValue(entry)}</List.Item>;
      if ('role' in entry || 'phone' in entry || 'title' in entry) {
        return <List.Item key={index}>
          <Descriptions size="small" column={{ xs: 1, sm: 2, md: 3 }}>
            <Descriptions.Item label="责任角色">{textValue(entry.role)}</Descriptions.Item>
            <Descriptions.Item label="姓名">{textValue(entry.name)}</Descriptions.Item>
            <Descriptions.Item label="职务">{textValue(entry.title)}</Descriptions.Item>
            <Descriptions.Item label="电话">{textValue(entry.phone)}</Descriptions.Item>
          </Descriptions>
          {statusTag(entry.status)}
        </List.Item>;
      }
      return <List.Item key={index}>
        <List.Item.Meta title={textValue(entry.name)} description={textValue(entry.note)} />
        {statusTag(entry.status)}
      </List.Item>;
    }} />;
  }

  if (!isRecord(value)) return <Typography.Text type="secondary">{textValue(value)}</Typography.Text>;

  const label = typeof value.label === 'string' ? value.label : undefined;
  const description = value.note ?? value.description;
  return <Space direction="vertical" size={4}>
    {label && <Typography.Text strong>{label}</Typography.Text>}
    <Typography.Text>{textValue(value.value ?? description ?? value.name ?? '已登记')}</Typography.Text>
    {description !== undefined && description !== value.value && <Typography.Text type="secondary">{textValue(description)}</Typography.Text>}
  </Space>;
}

export function MatrixPage() {
  const { siteId } = useSite();
  const query = useQuery({
    queryKey: ['matrix', siteId],
    queryFn: () => api<MatrixResponse>(`/api/matrix/overview?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const data = query.data;
  const summary = data?.summary ?? {};
  const remainingStats = Object.entries(summary).filter(([key]) =>
    !CORE_KPIS.includes(key as (typeof CORE_KPIS)[number]) && !['data_first', 'data_last', 'alarm_by_level'].includes(key),
  );
  const alarmLevels = isRecord(summary.alarm_by_level) ? Object.entries(summary.alarm_by_level) : [];
  const sectionTabs = SECTIONS.map(({ key, label }) => {
    const section = data?.[key] ?? {};
    const entries = Object.entries(section);
    return {
      key,
      label,
      children: entries.length ? <List
        dataSource={entries}
        renderItem={([itemKey, value]) => <List.Item>
          <List.Item.Meta title={fieldLabel(itemKey)} description={matrixDescription(value)} />
          {!Array.isArray(value) && isRecord(value) && statusTag(value.status)}
        </List.Item>}
      /> : <Empty description="暂无该模块数据" />,
    };
  });

  return <div className="page-wrap">
    <PageHeader title="运行管理矩阵" description="四全、四制、四预、四管与六项机制" />
    {!siteId ? <Alert type="info" showIcon message="请先选择水库" /> : query.isError ? (
      <Alert type="error" showIcon message="矩阵数据加载失败" description="请检查水库权限或稍后重试。" />
    ) : <>
      <Row gutter={[16, 16]}>
        {CORE_KPIS.map((key) => {
          const value = summary[key];
          const onlineRate = key === 'online_rate' && typeof value === 'number';
          return <Col xs={12} xl={6} key={key}>
            <Card loading={query.isLoading}>
              <Statistic
                title={fieldLabel(key)}
                value={onlineRate ? value * 100 : typeof value === 'number' ? value : formatSummaryValue(value)}
                suffix={onlineRate ? '%' : undefined}
              />
            </Card>
          </Col>;
        })}
      </Row>
      {query.isLoading && <Alert type="info" showIcon message="正在加载矩阵数据" />}

      {!query.isLoading && data && <>
        <Row gutter={[16, 16]} className="section-row">
          <Col xs={24} xl={12}>
            <Card title="观测时间">
              <Space direction="vertical">
                <Typography.Text type="secondary">首次观测：{formatBusinessTime(summary.data_first)}</Typography.Text>
                <Typography.Text type="secondary">最近观测：{formatBusinessTime(summary.data_last)}</Typography.Text>
              </Space>
            </Card>
          </Col>
          <Col xs={24} xl={12}>
            <Card title="预警级别分布">
              <Space wrap>{alarmLevels.map(([level, count]) => {
                const index = Number(level);
                const numeral = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ'][index - 1] ?? level;
                const color = index === 1 ? 'red' : index === 2 ? 'orange' : index === 3 ? 'gold' : 'blue';
                return <Tag key={level} color={color}>{numeral} 级：{textValue(count)}</Tag>;
              })}</Space>
            </Card>
          </Col>
        </Row>

        <Card className="section-row" title="运行管理体系">
          <Tabs items={sectionTabs} />
        </Card>

        <Card className="section-row" title={`机制清单 ${data.mechanisms?.length ?? 0} 项`}>
          <List
            dataSource={data.mechanisms ?? []}
            locale={{ emptyText: '暂无机制数据' }}
            renderItem={(item, index) => {
              const mechanism = isRecord(item) ? item : {};
              return <List.Item key={String(mechanism.key ?? index)}>
                <List.Item.Meta
                  title={textValue(mechanism.name)}
                  description={<Space direction="vertical" size={2}><Typography.Text>{textValue(mechanism.value)}</Typography.Text><Typography.Text type="secondary">{textValue(mechanism.note)}</Typography.Text></Space>}
                />
                {statusTag(mechanism.status)}
              </List.Item>;
            }}
          />
        </Card>

        <Card className="section-row" title={`差距清单 ${data.gaps?.length ?? 0} 项`}>
          <List dataSource={data.gaps ?? []} locale={{ emptyText: '暂无差距项' }} renderItem={(gap) => <List.Item>{gap}</List.Item>} />
        </Card>

        <Collapse className="section-row" items={[{
          key: 'more-stats',
          label: `其他统计 ${remainingStats.length} 项`,
          children: <Row gutter={[16, 16]}>
            {remainingStats.map(([key, value]) => <Col xs={12} xl={6} key={key}>
              <Card size="small"><Statistic title={fieldLabel(key)} value={typeof value === 'number' ? value : formatSummaryValue(value)} /></Card>
            </Col>)}
          </Row>,
        }]} />
      </>}
    </>}
  </div>;
}
