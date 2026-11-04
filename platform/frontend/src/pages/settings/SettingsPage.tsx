import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Divider, Form, Input, InputNumber, Row, Select, Tabs, Typography, message } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { StationInstrumentSection } from './StationInstrumentSection';

const responsibilityRoles = [
  { key: 'government', label: '政府责任人' },
  { key: 'department', label: '主管部门责任人' },
  { key: 'management', label: '管理单位责任人' },
  { key: 'patrol', label: '巡查责任人' },
];

export function SettingsPage() {
  const { user } = useAuth();
  const { site, siteId, refreshSites } = useSite();
  const client = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const [siteForm] = Form.useForm();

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

  if (!siteId) {
    return <div className="page-wrap"><Alert type="warning" showIcon message="请先选择水库" /></div>;
  }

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
            label: '测站与仪器',
            children: <StationInstrumentSection />,
          },
        ]}
      />
    </div>
  );
}
