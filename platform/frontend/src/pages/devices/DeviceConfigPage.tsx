import { Alert, Tabs, Typography } from 'antd';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { StationsPage, VideoChannelsPage } from './DevicesPages';
import { AlarmRules } from '../alarms/AlarmRules';
import { CapacityPage } from '../registry/RegistryPages';
import { StationInstrumentSection } from '../settings/StationInstrumentSection';

/**
 * 设备配置中心：把散落在「系统设置 / 测站与接入 / 视频通道 / 预警规则 / 水库名录」
 * 的配置能力聚合成一个入口，使用人员（manager）不用再找。全部复用现有组件，
 * 不新造业务逻辑；未选水库时各 Tab 自己的空态可见。
 */
export function DeviceConfigPage() {
  const { siteId, stations } = useSite();
  const { user } = useAuth();
  const manageable = user?.role === 'admin' || user?.role === 'manager';
  return (
    <div className="page-wrap">
      <PageHeader title="设备配置" description="测站、仪器、视频通道、预警规则与库容曲线的统一配置入口；使用人员可自助维护，无需开发人员改库。" />
      {!siteId ? (
        <Alert type="warning" showIcon message="请先选择水库" description={<Typography.Text type="secondary">设备按水库归属配置；顶部切换水库后再进入各配置项。</Typography.Text>} />
      ) : (
        <Tabs
          items={[
            { key: 'stations', label: '测站与仪器', children: <StationInstrumentSection /> },
            { key: 'import', label: '批量导入', children: <StationsPage embedded /> },
            { key: 'video', label: '视频通道', children: <VideoChannelsPage embedded /> },
            { key: 'rules', label: '预警规则', children: <AlarmRules siteId={siteId} stations={stations} manageable={manageable} /> },
            { key: 'capacity', label: '库容曲线', children: <CapacityPage embedded /> },
          ]}
        />
      )}
    </div>
  );
}
