import { Card, Col, Descriptions, Empty, List, Row, Space, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import type { Asset, Hazard, SafetyAppraisal } from '../../types/api';

const reservoirTypeLabels: Record<string, string> = {
  large1: '大(1)型',
  large2: '大(2)型',
  medium: '中型水库',
  small1: '小(1)型',
  small2: '小(2)型',
};

const responsibilityLabels: Record<string, string> = {
  government: '政府责任人',
  department: '主管部门责任人',
  management: '管理单位责任人',
  patrol: '巡查责任人',
};

type OpsSummary = {
  health_score?: number;
  health_level?: string;
  assets?: { total?: number; fault?: number };
  appraisals?: { total?: number; expiring?: number };
  stations?: { total?: number; offline?: number };
  issues?: string[];
};

function fmtLevel(value: number | null | undefined, unit = 'm') {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)} ${unit}` : '未登记';
}

export function EngineeringProfilePage() {
  const { siteId, site, stations } = useSite();
  const appraisals = useQuery({
    queryKey: ['profile-appraisals', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<SafetyAppraisal[]>(`/api/ops/appraisals?site_id=${siteId}`),
  });
  const assets = useQuery({
    queryKey: ['profile-assets', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<Asset[]>(`/api/ops/assets?site_id=${siteId}`),
  });
  const summary = useQuery({
    queryKey: ['profile-summary', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<OpsSummary>(`/api/ops/summary?site_id=${siteId}`),
  });
  const hazards = useQuery({
    queryKey: ['profile-hazards', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<Hazard[]>(`/api/inspection/hazards?site_id=${siteId}`),
  });

  if (!siteId || !site) return <PageHeader title="工程档案" description="请先选择有权限的水库" />;

  const responsibilities = Object.entries(site.responsibility || {});
  const levels = [
    { label: '正常蓄水位', value: site.normal_level },
    { label: '汛限水位', value: site.flood_limit_level },
    { label: '设计洪水位', value: site.design_flood_level },
    { label: '校核洪水位', value: site.check_flood_level },
    { label: '坝顶高程', value: site.crest_elevation },
    { label: '死水位', value: site.dead_level },
  ];
  const assetByCategory = (assets.data || []).reduce<Record<string, number>>((result, asset) => {
    result[asset.category] = (result[asset.category] || 0) + 1;
    return result;
  }, {});
  const openHazards = (hazards.data || []).filter((hazard) => hazard.status !== 'closed');
  const online = stations.filter((station) => station.status === 'online').length;
  const latestAppraisal = (appraisals.data || [])[0];

  return (
    <div className="page-wrap">
      <PageHeader
        title="工程档案"
        description={`${site.name} · 一页看清工程特征、责任体系、安全鉴定与资产`}
        extra={<Space wrap><Tag color="blue">{reservoirTypeLabels[site.reservoir_type || ''] || site.reservoir_type || '水库'}</Tag>{site.safety_category && <Tag color="success">{site.safety_category}</Tag>}<Tag>运维健康 {summary.data?.health_score ?? '—'}</Tag></Space>}
      />
      <div className="overview-kpis">
        <div className="overview-kpi"><span>总库容</span><strong>{fmtLevel(site.total_capacity, '万m³')}</strong><small>{site.dam_type || '坝型未登记'}</small></div>
        <div className="overview-kpi"><span>坝高</span><strong>{fmtLevel(site.dam_height, 'm')}</strong><small>坝顶 {fmtLevel(site.crest_elevation)}</small></div>
        <div className="overview-kpi"><span>集雨面积</span><strong>{fmtLevel(site.catchment_area_km2, 'km²')}</strong><small>水面 {fmtLevel(site.surface_area_km2, 'km²')}</small></div>
        <div className="overview-kpi"><span>安全鉴定</span><strong>{latestAppraisal?.conclusion || '未登记'}</strong><small>{latestAppraisal?.appraisal_date ? `鉴定于 ${latestAppraisal.appraisal_date}` : '暂无鉴定记录'}</small></div>
        <div className="overview-kpi"><span>测站在线</span><strong>{online} <small>/ {stations.length}</small></strong><small>{stations.length - online ? `${stations.length - online} 个离线` : '全部在线'}</small></div>
        <div className="overview-kpi"><span>未闭环隐患</span><strong style={{ color: openHazards.length ? '#bd3d39' : undefined }}>{openHazards.length}</strong><small>{summary.data?.assets?.fault ? `${summary.data.assets.fault} 项资产异常` : '资产状态正常'}</small></div>
      </div>

      <Row gutter={[16, 16]} className="section-row">
        <Col xs={24} xl={14}>
          <Card title="工程概况">
            <Descriptions column={{ xs: 1, sm: 2 }} size="small">
              <Descriptions.Item label="水库编码">{site.code}</Descriptions.Item>
              <Descriptions.Item label="所在地区">{site.region || '未登记'}</Descriptions.Item>
              <Descriptions.Item label="所在河流">{site.river || '未登记'}</Descriptions.Item>
              <Descriptions.Item label="建成年份">{site.built_year || '未登记'}</Descriptions.Item>
              <Descriptions.Item label="管理单位">{site.manager || '未登记'}</Descriptions.Item>
              <Descriptions.Item label="工程类型">{reservoirTypeLabels[site.reservoir_type || ''] || site.reservoir_type || '未登记'}</Descriptions.Item>
            </Descriptions>
            <Typography.Title level={5}>特征水位</Typography.Title>
            <Descriptions column={{ xs: 1, sm: 2 }} size="small">
              {levels.map((item) => <Descriptions.Item key={item.label} label={item.label}>{fmtLevel(item.value)}</Descriptions.Item>)}
            </Descriptions>
          </Card>
        </Col>
        <Col xs={24} xl={10}>
          <Card title="责任体系" extra={<Typography.Text type="secondary">{responsibilities.length} 类责任人</Typography.Text>}>
            {responsibilities.length ? (
              <List
                dataSource={responsibilities}
                renderItem={([key, person]) => (
                  <List.Item>
                    <List.Item.Meta
                      title={person.name || '未登记'}
                      description={`${responsibilityLabels[key] || key} · ${person.title || '职务未登记'}`}
                    />
                    <Typography.Text type="secondary">{person.phone || '电话未登记'}</Typography.Text>
                  </List.Item>
                )}
              />
            ) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="责任体系未登记" />}
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} className="section-row">
        <Col xs={24} xl={12}>
          <Card title={`安全鉴定 ${appraisals.data?.length || 0} 项`}>
            <List
              dataSource={appraisals.data || []}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无鉴定记录" /> }}
              renderItem={(item) => (
                <List.Item>
                  <List.Item.Meta
                    title={<Space>{item.title}<Tag color={item.conclusion?.includes('三') ? 'error' : 'success'}>{item.conclusion || '未结论'}</Tag></Space>}
                    description={`${item.organization || '鉴定机构未登记'} · 鉴定 ${item.appraisal_date || '—'} · 有效期至 ${item.valid_until || '—'}`}
                  />
                  {item.issues && <Typography.Text type="secondary">{item.issues}</Typography.Text>}
                </List.Item>
              )}
            />
          </Card>
        </Col>
        <Col xs={24} xl={12}>
          <Card title={`资产台账 ${assets.data?.length || 0} 项`} extra={<Typography.Text type="secondary">健康分 {summary.data?.health_score ?? '—'}</Typography.Text>}>
            <Space wrap>
              {Object.entries(assetByCategory).map(([category, count]) => <Tag key={category}>{enumLabel(category)} · {count}</Tag>)}
              {!Object.keys(assetByCategory).length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无资产" />}
            </Space>
            <Typography.Title level={5}>未闭环隐患</Typography.Title>
            <List
              size="small"
              dataSource={openHazards.slice(0, 5)}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无未闭环隐患" /> }}
              renderItem={(hazard) => (
                <List.Item>
                  <List.Item.Meta title={hazard.title} description={`${enumLabel(hazard.severity)} · ${formatBusinessTime(hazard.created_at)}`} />
                  <Tag color="error">{enumLabel(hazard.status)}</Tag>
                </List.Item>
              )}
            />
          </Card>
        </Col>
      </Row>

      <Card title="测站状态" className="section-row">
        <div className="station-strip">
          {stations.map((station) => (
            <div className={`station-chip ${station.status === 'online' ? 'online' : 'offline'}`} key={station.id}>
              <i /><span>{station.name}</span><small>{enumLabel(station.status || 'offline')}</small>
            </div>
          ))}
          {!stations.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无测站" />}
        </div>
      </Card>
    </div>
  );
}
