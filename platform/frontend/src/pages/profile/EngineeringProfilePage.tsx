import { PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Button, Card, Col, Descriptions, Empty, Form, Input, List, Modal, Row, Select, Space, Tabs, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import type { Alarm, Asset, Hazard, InspectionTask, SafetyAppraisal } from '../../types/api';

const reservoirTypeLabels: Record<string, string> = {
  large1: '大(1)型', large2: '大(2)型', medium: '中型水库', small1: '小(1)型', small2: '小(2)型',
};

const responsibilityLabels: Record<string, string> = {
  government: '政府责任人', department: '主管部门责任人', management: '管理单位责任人', patrol: '巡查责任人',
};

const levelMeta: Record<number, { color: string; label: string }> = {
  1: { color: 'red', label: 'Ⅰ级' }, 2: { color: 'orange', label: 'Ⅱ级' }, 3: { color: 'gold', label: 'Ⅲ级' }, 4: { color: 'blue', label: 'Ⅳ级' },
};

type OpsSummary = {
  health_score?: number;
  health_level?: string;
  assets?: { total?: number; fault?: number };
  appraisals?: { total?: number; expiring?: number };
  stations?: { total?: number; offline?: number };
  issues?: string[];
};

type Overview = {
  open_alarms?: number;
  inspection_open_tasks?: number;
  inspection_overdue_tasks?: number;
  hazards_open?: number;
};

function fmtLevel(value: number | null | undefined, unit = 'm') {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)} ${unit}` : '未登记';
}

export function EngineeringProfilePage() {
  const { siteId, site, stations } = useSite();
  const { user } = useAuth();
  const navigate = useNavigate();
  const client = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const [tab, setTab] = useState('overview');
  const [appraisalOpen, setAppraisalOpen] = useState(false);
  const [appraisalForm] = Form.useForm();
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
  const overview = useQuery({
    queryKey: ['profile-overview', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<Overview>(`/api/dashboard/overview?site_id=${siteId}`),
  });
  const alarms = useQuery({
    queryKey: ['profile-alarms', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<Alarm[]>(`/api/alarms?site_id=${siteId}&status=open&limit=10`),
  });
  const tasks = useQuery({
    queryKey: ['profile-tasks', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<InspectionTask[]>(`/api/inspection/tasks?site_id=${siteId}`),
  });

  async function createAppraisal(values: Record<string, unknown>) {
    if (!siteId) return;
    try {
      await api('/api/ops/appraisals', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
      message.success('安全鉴定已登记');
      setAppraisalOpen(false);
      appraisalForm.resetFields();
      await client.invalidateQueries({ queryKey: ['profile-appraisals', siteId] });
      await client.invalidateQueries({ queryKey: ['profile-summary', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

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
  const openTasks = (tasks.data || []).filter((task) => ['pending', 'in_progress', 'overdue'].includes(task.status));
  const online = stations.filter((station) => station.status === 'online').length;
  const latestAppraisal = (appraisals.data || [])[0];

  const kpis = [
    { label: '总库容', value: fmtLevel(site.total_capacity, '万m³'), note: site.dam_type || '坝型未登记' },
    { label: '坝高', value: fmtLevel(site.dam_height, 'm'), note: `坝顶 ${fmtLevel(site.crest_elevation)}` },
    { label: '集雨面积', value: fmtLevel(site.catchment_area_km2, 'km²'), note: `水面 ${fmtLevel(site.surface_area_km2, 'km²')}` },
    { label: '安全鉴定', value: latestAppraisal?.conclusion || '未登记', note: latestAppraisal?.appraisal_date ? `鉴定于 ${latestAppraisal.appraisal_date}` : '暂无鉴定记录' },
    { label: '测站在线', value: `${online} / ${stations.length}`, note: stations.length - online ? `${stations.length - online} 个离线` : '全部在线' },
    { label: '未闭环隐患', value: openHazards.length, note: summary.data?.assets?.fault ? `${summary.data.assets.fault} 项资产异常` : '资产状态正常', danger: openHazards.length > 0 },
  ];

  return (
    <div className="page-wrap">
      <PageHeader
        title="工程档案"
        description={`${site.name} · 工程特征、责任体系、监测、预警、巡检与资产`}
        extra={<Space wrap><Tag color="blue">{reservoirTypeLabels[site.reservoir_type || ''] || site.reservoir_type || '水库'}</Tag>{site.safety_category && <Tag color="success">{site.safety_category}</Tag>}<Tag>运维健康 {summary.data?.health_score ?? '—'}</Tag><Button className="no-print" icon={<PrinterOutlined />} onClick={() => window.print()}>打印档案</Button></Space>}
      />
      <div className="overview-kpis">
        {kpis.map((item) => <div className="overview-kpi" key={item.label}><span>{item.label}</span><strong style={{ color: item.danger ? '#bd3d39' : undefined }}>{item.value}</strong><small>{item.note}</small></div>)}
      </div>

      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: 'overview',
            label: '概况',
            children: <Row gutter={[16, 16]}>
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
                  <Space className="boundary-note"><Button size="small" onClick={() => navigate('/settings')}>修改特征水位</Button><Typography.Text type="secondary">修改后立即影响预警与纳雨能力估算</Typography.Text></Space>
                </Card>
              </Col>
              <Col xs={24} xl={10}>
                <Card title="责任体系" extra={<Typography.Text type="secondary">{responsibilities.length} 类责任人</Typography.Text>}>
                  {responsibilities.length ? <List dataSource={responsibilities} renderItem={([key, person]) => <List.Item><List.Item.Meta title={person.name || '未登记'} description={`${responsibilityLabels[key] || key} · ${person.title || '职务未登记'}`} /><Typography.Text type="secondary">{person.phone || '电话未登记'}</Typography.Text></List.Item>} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="责任体系未登记" />}
                </Card>
              </Col>
            </Row>,
          },
          {
            key: 'monitoring',
            label: '监测',
            children: <Card title={`测站状态 ${online}/${stations.length} 在线`} extra={<Space><Button size="small" onClick={() => navigate('/monitoring/rain')}>雨水情</Button><Button size="small" onClick={() => navigate('/monitoring/safety')}>安全监测</Button><Button size="small" onClick={() => navigate('/gis')}>一张图</Button></Space>}>
              <div className="station-strip">
                {stations.map((station) => <div className={`station-chip ${station.status === 'online' ? 'online' : 'offline'}`} key={station.id}><i /><span>{station.name}</span><small>{enumLabel(station.status || 'offline')}</small></div>)}
                {!stations.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无测站" />}
              </div>
              <Typography.Paragraph type="secondary" className="boundary-note">仅展示平台实际接入测站；离线测站不参与实时结论和纳雨能力估算。</Typography.Paragraph>
            </Card>,
          },
          {
            key: 'alarms',
            label: `预警（${alarms.data?.length || 0}）`,
            children: <Card title="未闭环预警" extra={<Button size="small" onClick={() => navigate('/alarms')}>进入预警页</Button>}>
              <List dataSource={alarms.data || []} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前没有未闭环预警" /> }} renderItem={(alarm) => <List.Item><List.Item.Meta title={<Space><Tag color={levelMeta[alarm.level]?.color}>{levelMeta[alarm.level]?.label}</Tag>{alarm.message}</Space>} description={`触发值 ${alarm.value} · ${formatBusinessTime(alarm.triggered_at)}`} /><Tag color={alarm.status === 'open' ? 'error' : 'warning'}>{alarm.status === 'open' ? '未处置' : '已确认'}</Tag></List.Item>} />
              <Typography.Paragraph type="secondary" className="boundary-note">共 {overview.data?.open_alarms ?? alarms.data?.length ?? 0} 条未闭环；确认和关闭需要到预警页完成。</Typography.Paragraph>
            </Card>,
          },
          {
            key: 'inspection',
            label: `巡检（${openTasks.length}）`,
            children: <Row gutter={[16, 16]}>
              <Col xs={24} xl={12}><Card title={`巡检待办 ${openTasks.length} 项`} extra={<Button size="small" onClick={() => navigate('/inspection')}>进入巡检</Button>}><List dataSource={openTasks} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待办巡检" /> }} renderItem={(task) => <List.Item><List.Item.Meta title={`巡检任务 #${task.id}`} description={`${task.assignee || '未指派'} · 截止 ${formatBusinessTime(task.due_at)}`} /><Tag color={task.status === 'overdue' ? 'error' : 'blue'}>{enumLabel(task.status)}</Tag></List.Item>} /></Card></Col>
              <Col xs={24} xl={12}><Card title={`未闭环隐患 ${openHazards.length} 项`}><List dataSource={openHazards.slice(0, 8)} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无未闭环隐患" /> }} renderItem={(hazard) => <List.Item><List.Item.Meta title={hazard.title} description={`${enumLabel(hazard.severity)} · ${formatBusinessTime(hazard.created_at)}`} /><Tag color="error">{enumLabel(hazard.status)}</Tag></List.Item>} /></Card></Col>
            </Row>,
          },
          {
            key: 'assets',
            label: `资产与鉴定（${(assets.data?.length || 0) + (appraisals.data?.length || 0)}）`,
            children: <Row gutter={[16, 16]}>
              <Col xs={24} xl={12}><Card title={`资产台账 ${assets.data?.length || 0} 项`} extra={<Typography.Text type="secondary">健康分 {summary.data?.health_score ?? '—'}</Typography.Text>}><Space wrap>{Object.entries(assetByCategory).map(([category, count]) => <Tag key={category}>{enumLabel(category)} · {count}</Tag>)}{!Object.keys(assetByCategory).length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无资产" />}</Space><Typography.Paragraph type="secondary" className="boundary-note">资产检查、备件和合同在“管护运维”中维护。</Typography.Paragraph><Button size="small" onClick={() => navigate('/operations')}>进入管护运维</Button></Card></Col>
              <Col xs={24} xl={12}><Card title={`安全鉴定 ${appraisals.data?.length || 0} 项`} extra={canEdit && <Button className="no-print" size="small" icon={<PlusOutlined />} onClick={() => setAppraisalOpen(true)}>登记鉴定</Button>}><List dataSource={appraisals.data || []} locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无鉴定记录" /> }} renderItem={(item) => <List.Item><List.Item.Meta title={<Space>{item.title}<Tag color={item.conclusion?.includes('三') ? 'error' : 'success'}>{item.conclusion || '未结论'}</Tag></Space>} description={`${item.organization || '鉴定机构未登记'} · 鉴定 ${item.appraisal_date || '—'} · 有效期至 ${item.valid_until || '—'}`} />{item.issues && <Typography.Text type="secondary">{item.issues}</Typography.Text>}</List.Item>} /></Card></Col>
            </Row>,
          },
          {
            key: 'archive',
            label: '档案与报表',
            children: <Card title="迎检资料">
              <Space wrap><Button onClick={() => navigate('/management')}>管理台账</Button><Button onClick={() => navigate('/reports')}>月报与整编</Button><Button onClick={() => navigate('/knowledge')}>制度与预案</Button><Button onClick={() => window.print()}>打印当前档案</Button></Space>
              <Typography.Paragraph type="secondary" className="boundary-note">报表和整编报告由平台实际观测生成；未接入设备不会补造数据。</Typography.Paragraph>
            </Card>,
          },
        ]}
      />

      <Modal className="no-print" title="登记安全鉴定" open={appraisalOpen} onCancel={() => setAppraisalOpen(false)} onOk={() => void appraisalForm.submit()} okText="保存">
        <Form form={appraisalForm} layout="vertical" onFinish={createAppraisal} initialValues={{ category: 'appraisal' }}>
          <Form.Item name="category" label="档案类别"><Select options={[{ value: 'registration', label: '注册登记' }, { value: 'appraisal', label: '安全鉴定' }, { value: 'identification', label: '安全认定' }, { value: 'reinforcement', label: '除险加固' }, { value: 'archive', label: '工程档案' }]} /></Form.Item>
          <Form.Item name="title" label="标题" rules={[{ required: true }]}><Input placeholder="2026 年大坝安全鉴定报告" /></Form.Item>
          <Row gutter={12}><Col span={12}><Form.Item name="organization" label="鉴定机构"><Input /></Form.Item></Col><Col span={12}><Form.Item name="conclusion" label="鉴定结论"><Input placeholder="一类坝 / 二类坝 / 三类坝" /></Form.Item></Col></Row>
          <Row gutter={12}><Col span={12}><Form.Item name="appraisal_date" label="鉴定日期"><Input type="date" /></Form.Item></Col><Col span={12}><Form.Item name="valid_until" label="有效期至"><Input type="date" /></Form.Item></Col></Row>
          <Form.Item name="issues" label="存在问题"><Input.TextArea rows={3} /></Form.Item>
          <Form.Item name="file_url" label="附件链接"><Input placeholder="https://… 或 /uploads/…" /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
