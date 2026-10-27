import { EditOutlined, PlusOutlined, PrinterOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Divider, Form, Input, InputNumber, Modal, Row, Select, Space, Table, Tabs, Tag, Typography, Upload, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import type { Station } from '../../types/api';

interface Instrument {
  id: number;
  site_id: number;
  station_id: number;
  name: string;
  model: string;
  serial_no: string;
  manufacturer: string;
  install_date: string | null;
  last_calibrated_on: string | null;
  calibration_valid_until: string | null;
  certificate_no: string;
  certificate_url: string;
  status: string;
  note: string;
}

const responsibilityRoles = [
  { key: 'government', label: '政府责任人' },
  { key: 'department', label: '主管部门责任人' },
  { key: 'management', label: '管理单位责任人' },
  { key: 'patrol', label: '巡查责任人' },
];

const metricOptions = [
  { value: 'water_level', label: '水位' },
  { value: 'water_level_down', label: '下游水位' },
  { value: 'rainfall', label: '雨量' },
  { value: 'pore_pressure', label: '渗压' },
  { value: 'displacement', label: '位移' },
  { value: 'gate', label: '闸门开度' },
];

export function SettingsPage() {
  const { user } = useAuth();
  const { site, stations, siteId, refreshSites } = useSite();
  const client = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const [siteForm] = Form.useForm();
  const [stationForm] = Form.useForm();
  const [instrumentForm] = Form.useForm();
  const [stationOpen, setStationOpen] = useState(false);
  const [editingStation, setEditingStation] = useState<Station | null>(null);
  const [instrumentOpen, setInstrumentOpen] = useState(false);
  const [editingInstrument, setEditingInstrument] = useState<Instrument | null>(null);
  const [ledgerStation, setLedgerStation] = useState<Station | null>(null);
  const [ledgerForm] = Form.useForm();

  const instruments = useQuery({
    queryKey: ['instruments', siteId],
    queryFn: () => api<Instrument[]>(`/api/instruments?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });

  useEffect(() => {
    if (site) siteForm.setFieldsValue(site);
  }, [site, siteForm]);

  async function saveSite(values: Record<string, unknown>) {
    if (!siteId) return;
    try {
      await api(`/api/sites/${siteId}`, { method: 'PATCH', body: jsonBody(values) });
      message.success('水库基础信息已保存');
      refreshSites();
      await client.invalidateQueries();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  function openStation(row?: Station) {
    setEditingStation(row || null);
    stationForm.resetFields();
    stationForm.setFieldsValue(row || { metric: 'water_level', unit: 'm', expected_interval_minutes: 60, status: 'online', type: 'water_level' });
    setStationOpen(true);
  }

  async function saveStation(values: Record<string, unknown>) {
    if (!siteId) return;
    try {
      if (editingStation) {
        await api(`/api/stations/${editingStation.id}`, { method: 'PATCH', body: jsonBody(values) });
        message.success('测站已更新');
      } else {
        await api('/api/stations', { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
        message.success('测站已登记');
      }
      setStationOpen(false);
      setEditingStation(null);
      refreshSites();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  function openLedger(row: Station) {
    setLedgerStation(row);
    ledgerForm.resetFields();
    ledgerForm.setFieldsValue({
      address: row.address || '',
      established_on: row.established_on || '',
      datum: row.datum || '',
      management_unit: row.management_unit || '',
      observer: row.observer || '',
      ledger_note: row.ledger_note || '',
    });
  }

  async function saveLedger(values: Record<string, unknown>) {
    if (!ledgerStation) return;
    try {
      const updated = await api<Station>(`/api/stations/${ledgerStation.id}`, { method: 'PATCH', body: jsonBody(values) });
      message.success('考证表已保存');
      setLedgerStation(updated);
      refreshSites();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  function openInstrument(row?: Instrument) {
    setEditingInstrument(row || null);
    instrumentForm.resetFields();
    instrumentForm.setFieldsValue(row || { station_id: stations[0]?.id, status: 'active' });
    setInstrumentOpen(true);
  }

  async function saveInstrument(values: Record<string, unknown>) {
    if (!siteId) return;
    try {
      if (editingInstrument) {
        await api(`/api/instruments/${editingInstrument.id}`, { method: 'PATCH', body: jsonBody(values) });
        message.success('仪器履历已更新');
      } else {
        await api(`/api/stations/${values.station_id}/instruments`, { method: 'POST', body: jsonBody({ ...values, site_id: siteId }) });
        message.success('仪器已登记');
      }
      setInstrumentOpen(false);
      setEditingInstrument(null);
      await client.invalidateQueries({ queryKey: ['instruments', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  }

  async function uploadCertificate(id: number, file: File) {
    const form = new FormData();
    form.append('file', file);
    try {
      await api(`/api/instruments/${id}/certificate`, { method: 'POST', body: form });
      message.success('检定证书已上传');
      await client.invalidateQueries({ queryKey: ['instruments', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '上传失败');
    }
  }

  if (!siteId) {
    return <div className="page-wrap"><Alert type="warning" showIcon message="请先选择水库" /></div>;
  }

  const stationName = (id: number) => stations.find((station) => station.id === id)?.name || `#${id}`;

  return (
    <div className="page-wrap">
      <PageHeader
        title="系统设置"
        description="水库特征水位、责任体系、测站参数与仪器检定履历"
        extra={<Button icon={<ReloadOutlined />} onClick={() => { refreshSites(); void client.invalidateQueries({ queryKey: ['instruments', siteId] }); }}>刷新</Button>}
      />
      {!canEdit && <Alert className="section-row" type="info" showIcon message="当前账号为只读权限，修改入口已隐藏。" />}
      <Tabs
        items={[
          {
            key: 'site',
            label: '水库信息',
            children: (
              <Card>
                <Form form={siteForm} layout="vertical" onFinish={saveSite} disabled={!canEdit}>
                  <Divider orientation="left">基本信息</Divider>
                  <Row gutter={16}>
                    <Col xs={24} md={8}><Form.Item name="name" label="水库名称" rules={[{ required: true }]}><Input /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="region" label="行政区"><Input /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="river" label="所在河流"><Input /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="reservoir_type" label="工程规模"><Select options={[{ value: 'small2', label: '小(2)型' }, { value: 'small1', label: '小(1)型' }, { value: 'medium', label: '中型' }, { value: 'large', label: '大型' }]} /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="total_capacity" label="总库容（万 m³）"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="built_year" label="建成年份"><InputNumber min={1900} max={2100} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="dam_type" label="坝型"><Input /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="dam_height" label="最大坝高（m）"><InputNumber min={0} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="safety_category" label="安全类别"><Input /></Form.Item></Col>
                    <Col xs={24} md={8}><Form.Item name="manager" label="管理单位"><Input /></Form.Item></Col>
                    <Col xs={12} md={4}><Form.Item name="lon" label="经度"><InputNumber min={-180} max={180} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={12} md={4}><Form.Item name="lat" label="纬度"><InputNumber min={-90} max={90} style={{ width: '100%' }} /></Form.Item></Col>
                  </Row>
                  <Divider orientation="left">特征水位与库容</Divider>
                  <Row gutter={16}>
                    <Col xs={12} md={4}><Form.Item name="dead_level" label="死水位"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={12} md={4}><Form.Item name="normal_level" label="正常蓄水位"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={12} md={4}><Form.Item name="flood_limit_level" label="汛限水位"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={12} md={4}><Form.Item name="design_flood_level" label="设计洪水位"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={12} md={4}><Form.Item name="check_flood_level" label="校核洪水位"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={12} md={4}><Form.Item name="crest_elevation" label="坝顶高程"><InputNumber step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={12} md={6}><Form.Item name="catchment_area_km2" label="集雨面积（km²）"><InputNumber min={0} step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
                    <Col xs={12} md={6}><Form.Item name="surface_area_km2" label="水面面积（km²）"><InputNumber min={0} step={0.01} style={{ width: '100%' }} /></Form.Item></Col>
                  </Row>
                  <Divider orientation="left">责任人</Divider>
                  <Row gutter={16}>
                    {responsibilityRoles.map((role) => (
                      <Col xs={24} md={12} xl={6} key={role.key}>
                        <Typography.Text strong>{role.label}</Typography.Text>
                        <Form.Item name={['responsibility', role.key, 'name']} label="姓名"><Input /></Form.Item>
                        <Form.Item name={['responsibility', role.key, 'title']} label="职务"><Input /></Form.Item>
                        <Form.Item name={['responsibility', role.key, 'phone']} label="电话"><Input /></Form.Item>
                      </Col>
                    ))}
                  </Row>
                  {canEdit && <Button type="primary" htmlType="submit">保存水库信息</Button>}
                </Form>
              </Card>
            ),
          },
          {
            key: 'stations',
            label: `测站与仪器（${stations.length}）`,
            children: (
              <Space direction="vertical" size={16} style={{ width: '100%' }}>
                <Card title="测站参数" extra={canEdit && <Button type="primary" icon={<PlusOutlined />} onClick={() => openStation()}>新增测站</Button>}>
                  <Table<Station>
                    rowKey="id"
                    dataSource={stations}
                    scroll={{ x: 1000 }}
                    pagination={false}
                    columns={[
                      { title: '编码', dataIndex: 'code', width: 130 },
                      { title: '名称', dataIndex: 'name', width: 150 },
                      { title: '指标', dataIndex: 'metric', width: 110, render: (value: string) => enumLabel(value) },
                      { title: '单位', dataIndex: 'unit', width: 80 },
                      { title: '采样间隔', dataIndex: 'expected_interval_minutes', width: 100, render: (value: number) => `${value ?? '—'} 分钟` },
                      { title: '量程', width: 140, render: (_value: unknown, row: Station) => `${row.range_min ?? '—'} ~ ${row.range_max ?? '—'}` },
                      { title: '坐标', width: 180, render: (_value: unknown, row: Station) => row.lon && row.lat ? `${row.lon}, ${row.lat}` : '未登记' },
                      { title: '状态', dataIndex: 'status', width: 90, render: (value: string) => <Tag color={value === 'online' ? 'success' : 'warning'}>{enumLabel(value)}</Tag> },
                      { title: '操作', width: 180, render: (_value: unknown, row: Station) => <Space>{canEdit && <Button type="link" icon={<EditOutlined />} onClick={() => openStation(row)}>编辑</Button>}<Button type="link" onClick={() => openLedger(row)}>考证表</Button></Space> },
                    ].filter((column) => Object.keys(column).length > 0) as never}
                  />
                </Card>
                <Card title="仪器履历与检定证书" extra={canEdit && <Button icon={<PlusOutlined />} onClick={() => openInstrument()}>登记仪器</Button>}>
                  <Table<Instrument>
                    rowKey="id"
                    loading={instruments.isLoading}
                    dataSource={instruments.data || []}
                    scroll={{ x: 1100 }}
                    pagination={{ pageSize: 10 }}
                    columns={[
                      { title: '测站', dataIndex: 'station_id', width: 140, render: (value: number) => stationName(value) },
                      { title: '仪器', dataIndex: 'name', width: 140 },
                      { title: '型号', dataIndex: 'model', width: 110, render: (value: string) => value || '—' },
                      { title: '出厂编号', dataIndex: 'serial_no', width: 120, render: (value: string) => value || '—' },
                      { title: '上次检定', dataIndex: 'last_calibrated_on', width: 110, render: (value: string) => value || '—' },
                      { title: '有效期至', dataIndex: 'calibration_valid_until', width: 110, render: (value: string) => value || '—' },
                      { title: '证书', dataIndex: 'certificate_url', width: 150, render: (value: string) => value ? <a href={value} target="_blank" rel="noreferrer">查看证书</a> : <Typography.Text type="secondary">未上传</Typography.Text> },
                      { title: '状态', dataIndex: 'status', width: 90, render: (value: string) => <Tag color={value === 'active' ? 'success' : 'default'}>{enumLabel(value)}</Tag> },
                      canEdit ? { title: '操作', width: 220, render: (_value: unknown, row: Instrument) => <Space><Button type="link" onClick={() => openInstrument(row)}>编辑</Button><Upload showUploadList={false} beforeUpload={(file) => { void uploadCertificate(row.id, file as File); return false; }}><Button type="link" icon={<UploadOutlined />}>上传证书</Button></Upload></Space> } : {},
                    ].filter((column) => Object.keys(column).length > 0) as never}
                    locale={{ emptyText: '暂无仪器履历' }}
                  />
                </Card>
              </Space>
            ),
          },
        ]}
      />

      <Modal title={editingStation ? '编辑测站' : '新增测站'} open={stationOpen} onCancel={() => setStationOpen(false)} onOk={() => void stationForm.submit()} okText="保存">
        <Form form={stationForm} layout="vertical" onFinish={saveStation}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="code" label="测站编码" rules={[{ required: true }]}><Input disabled={Boolean(editingStation)} /></Form.Item></Col>
            <Col span={12}><Form.Item name="name" label="测站名称" rules={[{ required: true }]}><Input /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="metric" label="监测指标" rules={[{ required: true }]}><Select options={metricOptions} /></Form.Item></Col>
            <Col span={12}><Form.Item name="unit" label="单位"><Input /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="expected_interval_minutes" label="采样间隔（分钟）"><InputNumber min={1} style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={12}><Form.Item name="status" label="状态"><Select options={[{ value: 'online', label: '在线' }, { value: 'offline', label: '离线' }, { value: 'maintenance', label: '维护' }]} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="range_min" label="量程下限"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={12}><Form.Item name="range_max" label="量程上限"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="lon" label="经度"><InputNumber min={-180} max={180} style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={12}><Form.Item name="lat" label="纬度"><InputNumber min={-90} max={90} style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="telemetry_code" label="遥测站码"><Input /></Form.Item>
        </Form>
      </Modal>

      <Modal title={editingInstrument ? '编辑仪器履历' : '登记仪器'} open={instrumentOpen} onCancel={() => setInstrumentOpen(false)} onOk={() => void instrumentForm.submit()} okText="保存">
        <Form form={instrumentForm} layout="vertical" onFinish={saveInstrument}>
          <Form.Item name="station_id" label="所属测站" rules={[{ required: true }]}><Select disabled={Boolean(editingInstrument)} options={stations.map((station) => ({ value: station.id, label: `${station.name}（${station.code}）` }))} /></Form.Item>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="name" label="仪器名称" rules={[{ required: true }]}><Input placeholder="雷达水位计" /></Form.Item></Col>
            <Col span={12}><Form.Item name="model" label="型号"><Input /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="serial_no" label="出厂编号"><Input /></Form.Item></Col>
            <Col span={12}><Form.Item name="manufacturer" label="厂商"><Input /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="last_calibrated_on" label="上次检定"><Input type="date" /></Form.Item></Col>
            <Col span={12}><Form.Item name="calibration_valid_until" label="有效期至"><Input type="date" /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="certificate_no" label="证书编号"><Input /></Form.Item></Col>
            <Col span={12}><Form.Item name="status" label="状态"><Select options={[{ value: 'active', label: '在用' }, { value: 'retired', label: '停用' }, { value: 'repair', label: '维修' }]} /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="备注"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>

      <Modal
        className="station-ledger"
        title={`测站考证表 · ${ledgerStation?.name || ''}`}
        open={Boolean(ledgerStation)}
        onCancel={() => setLedgerStation(null)}
        width={820}
        footer={<Space><Button icon={<PrinterOutlined />} onClick={() => window.print()}>打印考证表</Button>{canEdit && <Button type="primary" onClick={() => void ledgerForm.submit()}>保存考证信息</Button>}</Space>}
      >
        {ledgerStation && (
          <>
            <Descriptions column={{ xs: 1, sm: 2 }} size="small" bordered>
              <Descriptions.Item label="测站编码">{ledgerStation.code}</Descriptions.Item>
              <Descriptions.Item label="测站名称">{ledgerStation.name}</Descriptions.Item>
              <Descriptions.Item label="监测项目">{enumLabel(ledgerStation.metric)}</Descriptions.Item>
              <Descriptions.Item label="单位">{ledgerStation.unit || '—'}</Descriptions.Item>
              <Descriptions.Item label="经纬度">{ledgerStation.lon && ledgerStation.lat ? `${ledgerStation.lon}, ${ledgerStation.lat}` : '未登记'}</Descriptions.Item>
              <Descriptions.Item label="安装日期">{ledgerStation.install_date || '未登记'}</Descriptions.Item>
              <Descriptions.Item label="考证更新时间">{ledgerStation.ledger_updated_at ? formatBusinessTime(ledgerStation.ledger_updated_at) : '未登记'}</Descriptions.Item>
              <Descriptions.Item label="状态">{enumLabel(ledgerStation.status || 'offline')}</Descriptions.Item>
            </Descriptions>
            <Form form={ledgerForm} layout="vertical" onFinish={saveLedger} disabled={!canEdit} style={{ marginTop: 16 }}>
              <Row gutter={12}>
                <Col xs={24} md={12}><Form.Item name="address" label="测站地址"><Input placeholder="乡镇/村/坝址" /></Form.Item></Col>
                <Col xs={12} md={6}><Form.Item name="established_on" label="设立时间"><Input type="date" /></Form.Item></Col>
                <Col xs={12} md={6}><Form.Item name="datum" label="高程基面"><Input placeholder="1985 国家高程基准" /></Form.Item></Col>
              </Row>
              <Row gutter={12}>
                <Col xs={24} md={12}><Form.Item name="management_unit" label="管理单位"><Input /></Form.Item></Col>
                <Col xs={24} md={12}><Form.Item name="observer" label="观测/考证人"><Input /></Form.Item></Col>
              </Row>
              <Form.Item name="ledger_note" label="考证说明"><Input.TextArea rows={3} placeholder="埋设情况、水准点、观测方式、历史变更等" /></Form.Item>
            </Form>
            <Typography.Title level={5}>仪器履历与检定证书</Typography.Title>
            <Table<Instrument>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={(instruments.data || []).filter((item) => item.station_id === ledgerStation.id)}
              locale={{ emptyText: '该测站暂无仪器履历' }}
              columns={[
                { title: '仪器', dataIndex: 'name' },
                { title: '型号', dataIndex: 'model', render: (value: string) => value || '—' },
                { title: '出厂编号', dataIndex: 'serial_no', render: (value: string) => value || '—' },
                { title: '检定有效期', dataIndex: 'calibration_valid_until', render: (value: string) => value || '—' },
                { title: '证书', dataIndex: 'certificate_url', render: (value: string) => value ? <a href={value} target="_blank" rel="noreferrer">查看</a> : '—' },
              ]}
            />
            <Typography.Paragraph type="secondary" className="boundary-note">考证信息来自平台测站台账；打印后由观测人、校核人和管理单位签字盖章归档。</Typography.Paragraph>
          </>
        )}
      </Modal>
    </div>
  );
}
