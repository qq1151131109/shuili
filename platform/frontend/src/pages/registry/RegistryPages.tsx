import { Alert, Card, Table, Tag, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { ModulePlaceholder } from '../../components/ModulePlaceholder';
import { useSite } from '../../sites/SiteProvider';
import type { SafetyAppraisal, Site } from '../../types/api';
import { formatBusinessTime, formatValue } from '../../utils/display';

const RESERVOIR_TYPE: Record<string, string> = {
  large1: '大(1)型', large2: '大(2)型', medium: '中型', small1: '小(1)型', small2: '小(2)型',
};

const APPRAISAL_CATEGORY: Record<string, string> = {
  registration: '注册登记',
  appraisal: '安全鉴定',
  reinforcement: '除险加固',
};

export function RegistryPage() {
  const sites = useQuery({ queryKey: ['sites-registry'], queryFn: () => api<Site[]>('/api/sites') });
  return (
    <div className="page-wrap">
      <PageHeader title="水库名录" description="本账号可见水库的基础信息与特征指标；新增和修改在一库一档完成。" />
      {sites.isError ? <Alert type="error" showIcon message="水库名录加载失败" /> : (
        <Card size="small" title={`水库 ${sites.data?.length || 0} 座`}>
          <Table
            rowKey="id"
            size="small"
            loading={sites.isLoading}
            dataSource={sites.data || []}
            pagination={{ pageSize: 12, hideOnSinglePage: true }}
            scroll={{ x: 1100 }}
            columns={[
              { title: '编码', dataIndex: 'code', width: 120 },
              { title: '名称', dataIndex: 'name', width: 160 },
              { title: '地区', dataIndex: 'region', render: (value) => value || '—' },
              { title: '类型', dataIndex: 'reservoir_type', width: 100, render: (value) => RESERVOIR_TYPE[value] || value || '—' },
              { title: '总库容', dataIndex: 'total_capacity', width: 120, render: (value) => value == null ? '—' : `${formatValue(value, 0)} 万m³` },
              { title: '正常蓄水位', dataIndex: 'normal_level', width: 120, render: (value) => value == null ? '—' : `${formatValue(value, 2)} m` },
              { title: '汛限水位', dataIndex: 'flood_limit_level', width: 120, render: (value) => value == null ? '—' : `${formatValue(value, 2)} m` },
              { title: '坝高', dataIndex: 'dam_height', width: 90, render: (value) => value == null ? '—' : `${formatValue(value, 1)} m` },
              { title: '安全类别', dataIndex: 'safety_category', width: 110, render: (value) => value ? <Tag color="success">{value}</Tag> : <Tag color="warning">未登记</Tag> },
              { title: '管理单位', dataIndex: 'manager', render: (value) => value || '—' },
            ]}
            locale={{ emptyText: '本账号没有可见水库' }}
          />
        </Card>
      )}
    </div>
  );
}

export function CapacityPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '库容曲线',
        summary: '水位—面积—库容关系与特征库容；曲线未录入时不计算蓄水量和可蓄水量。',
        status: '未录入',
        items: [
          { name: '水位—面积—库容曲线', source: '设计资料 / 竣工验收资料', status: '未录入' },
          { name: '特征水位与特征库容', source: '一库一档', status: '未录入' },
          { name: '泄流曲线', source: '管护运维 / 泄流曲线', status: '未配置' },
        ],
        related: [{ label: '一库一档', path: '/profile' }, { label: '管护运维', path: '/operations' }],
      }}
    />
  );
}

function AppraisalTable({ category }: { category: 'appraisal' | 'reinforcement' }) {
  const { siteId } = useSite();
  const appraisals = useQuery({
    queryKey: ['appraisals', siteId],
    queryFn: () => api<SafetyAppraisal[]>(`/api/ops/appraisals?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const rows = (appraisals.data || []).filter((item) => item.category === category);
  return (
    <Card size="small" title={`${APPRAISAL_CATEGORY[category]}记录 ${rows.length} 条`}>
      <Table
        rowKey="id"
        size="small"
        loading={appraisals.isLoading}
        dataSource={rows}
        pagination={{ pageSize: 10, hideOnSinglePage: true }}
        columns={[
          { title: '名称', dataIndex: 'title' },
          { title: '类别', dataIndex: 'category', width: 110, render: (value) => APPRAISAL_CATEGORY[value] || value },
          { title: '组织单位', dataIndex: 'organization', render: (value) => value || '—' },
          { title: '鉴定日期', dataIndex: 'appraisal_date', width: 120, render: (value) => value ? formatBusinessTime(value) : '—' },
          { title: '有效期至', dataIndex: 'valid_until', width: 120, render: (value) => value ? formatBusinessTime(value) : '—' },
          { title: '结论', dataIndex: 'conclusion', render: (value) => value || '—' },
          { title: '存在问题', dataIndex: 'issues', render: (value) => value || '—' },
        ]}
        locale={{ emptyText: `尚无${APPRAISAL_CATEGORY[category]}记录` }}
      />
      <Typography.Paragraph type="secondary" className="section-row" style={{ marginBottom: 0 }}>
        记录在一库一档维护，本页按类别汇总。
      </Typography.Paragraph>
    </Card>
  );
}

export function AppraisalPage() {
  return (
    <div className="page-wrap">
      <PageHeader title="安全鉴定" description="大坝安全鉴定结论与有效期；到期前应重新鉴定。" />
      <AppraisalTable category="appraisal" />
    </div>
  );
}

export function ReinforcementPage() {
  return (
    <div className="page-wrap">
      <PageHeader title="除险加固" description="除险加固项目与竣工验收记录。" />
      <AppraisalTable category="reinforcement" />
    </div>
  );
}

export function DangerousPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '病险水库',
        summary: '病险认定、核查结论与整改销号；当前没有病险认定记录。',
        status: '未配置',
        items: [
          { name: '病险认定与核查结论', source: '安全鉴定 / 主管部门认定', status: '未录入' },
          { name: '限制运用措施', source: '调度方案 / 防汛预案', status: '未配置' },
          { name: '整改与销号', source: '除险加固项目', status: '未接入' },
        ],
        related: [{ label: '安全鉴定', path: '/appraisal' }, { label: '除险加固', path: '/reinforcement' }],
      }}
    />
  );
}

export function DecommissionPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '降等报废',
        summary: '降等、报废的申请、批复与销号；当前未接入主管部门流程。',
        status: '未接入',
        items: [
          { name: '降等报废申请', source: '水管单位 / 主管部门', status: '未接入' },
          { name: '技术认定与批复', source: '主管部门', status: '未接入' },
          { name: '销号与名录变更', source: '水库名录', status: '未接入' },
        ],
        related: [{ label: '水库名录', path: '/registry' }, { label: '安全鉴定', path: '/appraisal' }],
      }}
    />
  );
}

export function SupervisionPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '运行管理督查',
        summary: '督查任务、问题清单与整改反馈；当前没有督查任务数据。',
        status: '未配置',
        items: [
          { name: '督查任务与检查表', source: '运行管理矩阵 / 上级下达', status: '未配置' },
          { name: '问题清单与整改', source: '现场检查', status: '未接入' },
          { name: '整改复核与销号', source: '水管单位', status: '未接入' },
        ],
        related: [{ label: '运行管理矩阵', path: '/matrix' }, { label: '巡检', path: '/inspection' }],
      }}
    />
  );
}

export function AssessmentPage() {
  return (
    <ModulePlaceholder
      spec={{
        title: '考核评价',
        summary: '运行管理考核指标、评分与结果；当前未配置考核指标。',
        status: '未配置',
        items: [
          { name: '考核指标与评分细则', source: '省级 / 市级考核办法', status: '未配置' },
          { name: '自评与复核', source: '水管单位 / 主管部门', status: '未接入' },
          { name: '考核结果与排名', source: '主管部门', status: '未接入' },
        ],
        related: [{ label: '运行管理矩阵', path: '/matrix' }, { label: '运行管理督查', path: '/supervision' }],
      }}
    />
  );
}
