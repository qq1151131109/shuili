import { EditOutlined, PlusOutlined, PrinterOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Empty, Form, Input, Modal, Row, Select, Space, Tabs, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { CapacityPage } from '../registry/RegistryPages';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import type { SafetyAppraisal } from '../../types/api';
import { formatBusinessTime } from '../../utils/display';
import {
  APPRAISAL_CATEGORIES, LEDGER_CATEGORIES, LEVEL_FIELDS, REQUIRED_LEDGER_CATEGORIES, RESPONSIBILITY_ROLES,
  appraisalValidity, archiveGaps, attachmentUrl, categoryDateLabel, groupAppraisals, latestAppraisal,
} from './helpers';
import type { ArchiveGap } from './helpers';

const reservoirTypeLabels: Record<string, string> = {
  large1: '大(1)型', large2: '大(2)型', medium: '中型水库', small1: '小(1)型', small2: '小(2)型',
};

type OpsSummary = {
  generated_at?: string;
  assets?: { total?: number; by_status?: Record<string, number>; check_due?: number };
  appraisals?: { total?: number; expiring?: number };
};

type Overview = {
  open_alarms?: number;
  inspection_open_tasks?: number;
  inspection_overdue_tasks?: number;
  hazards_open?: number;
};

type ManagementRecord = { category: string; status: string };

type AppraisalValues = {
  category: string;
  title: string;
  organization?: string;
  conclusion?: string;
  appraisal_date?: string;
  valid_until?: string;
  issues?: string;
  file_url?: string;
};

const validityColors: Record<string, string> = { valid: 'success', expiring: 'warning', expired: 'error', missing: 'default' };
const gapLabels: Record<ArchiveGap['kind'], string> = {
  missing: '未登记', expiring: '即将到期', expired: '已过期', attachment: '缺附件', ledger: '台账异常',
};
const gapColors: Record<ArchiveGap['kind'], string> = {
  missing: 'default', expiring: 'warning', expired: 'error', attachment: 'gold', ledger: 'warning',
};

function fmtLevel(value: number | null | undefined, unit = 'm') {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)} ${unit}` : '未登记';
}

function conclusionColor(value: string) {
  if (value.includes('三')) return 'error';
  if (value.includes('二')) return 'warning';
  return 'success';
}

function QueryError({ error, retry, message: text }: { error: unknown; retry: () => unknown; message: string }) {
  if (!error) return null;
  return <Alert type="error" showIcon message={text} action={<Button size="small" onClick={() => void retry()}>重试</Button>} />;
}

export function EngineeringProfilePage({ initialTab = 'archive' }: { initialTab?: 'archive' | 'capacity' } = {}) {
  const { siteId, site } = useSite();
  const { user } = useAuth();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const activeTab = initialTab === 'capacity' || params.get('tab') === 'capacity' ? 'capacity' : 'archive';
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<SafetyAppraisal | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<AppraisalValues>();
  const watchedCategory = Form.useWatch('category', form) || 'appraisal';
  const dateFieldLabel = watchedCategory === 'archive' ? '日期' : `${categoryDateLabel(watchedCategory)}日期`;
  const organizationLabel = watchedCategory === 'registration'
    ? '登记机关'
    : watchedCategory === 'appraisal'
      ? '鉴定机构'
      : watchedCategory === 'identification'
        ? '认定机构'
        : watchedCategory === 'reinforcement'
          ? '验收单位'
          : '出具机构';
  const titlePlaceholder = watchedCategory === 'appraisal'
    ? '如：2026 年大坝安全鉴定报告'
    : watchedCategory === 'registration'
      ? '如：小型水库注册登记证'
      : watchedCategory === 'reinforcement'
        ? '如：除险加固竣工验收'
        : '档案标题';

  const appraisals = useQuery({
    queryKey: ['profile-appraisals', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<SafetyAppraisal[]>(`/api/ops/appraisals?site_id=${siteId}`),
  });
  const summary = useQuery({
    queryKey: ['profile-summary', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<OpsSummary>(`/api/ops/summary?site_id=${siteId}`),
  });
  const overview = useQuery({
    queryKey: ['profile-overview', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<Overview>(`/api/dashboard/overview?site_id=${siteId}`),
  });
  const ledger = useQuery({
    queryKey: ['profile-ledger', siteId],
    enabled: Boolean(siteId),
    queryFn: () => api<ManagementRecord[]>(`/api/management-records?site_id=${siteId}`),
  });

  if (!siteId || !site) {
    return <PageHeader title="一库一档" description="请先选择有权限的水库" />;
  }

  const records = appraisals.data || [];
  const latest = latestAppraisal(records);
  const latestValidity = appraisalValidity(latest?.valid_until);
  const latestValidityText = latest?.valid_until
    ? latestValidity.state === 'valid'
      ? `有效期至 ${latest.valid_until}`
      : `${latestValidity.label}（${latest.valid_until}）`
    : latestValidity.label;
  const gaps = appraisals.data ? archiveGaps({ site, appraisals: appraisals.data, ledger: ledger.data }) : [];
  const appraisalsKnown = Boolean(appraisals.data);
  const ledgerKnown = Boolean(ledger.data);
  const groups = groupAppraisals(records);
  const faultAssets = summary.data?.assets?.by_status?.fault;
  const registeredRoles = RESPONSIBILITY_ROLES.filter((role) => site.responsibility?.[role.key]?.name).length;
  const generatedAt = summary.data?.generated_at ? formatBusinessTime(summary.data.generated_at) : '';

  const kpis = [
    { label: '总库容', value: fmtLevel(site.total_capacity, '万m³'), note: site.dam_type || '坝型未登记', danger: false },
    { label: '坝高', value: fmtLevel(site.dam_height, 'm'), note: `坝顶 ${fmtLevel(site.crest_elevation)}`, danger: false },
    {
      label: '安全鉴定',
      value: appraisals.isLoading || appraisals.isError ? '—' : latest?.conclusion || (latest ? '结论未登记' : '未登记'),
      note: appraisals.isLoading
        ? '正在加载鉴定记录'
        : appraisals.isError
          ? '鉴定数据获取失败'
          : latest
            ? <><span>{latest.appraisal_date ? `鉴定于 ${latest.appraisal_date}` : '鉴定日期未登记'}</span><span>{latestValidityText}</span></>
            : '尚未录入安全鉴定',
      danger: latestValidity.state === 'expired' || latestValidity.state === 'expiring',
    },
    {
      label: '未闭环隐患',
      value: overview.isLoading || overview.isError ? '—' : overview.data?.hazards_open ?? '—',
      note: overview.isLoading
        ? '正在加载巡检数据'
        : overview.isError
          ? '巡检数据获取失败'
          : `巡检待办 ${overview.data?.inspection_open_tasks ?? '—'} 项 · 逾期 ${overview.data?.inspection_overdue_tasks ?? '—'} 项`,
      danger: Boolean(overview.data?.hazards_open),
    },
  ];

  function openEditor(record: SafetyAppraisal | null) {
    setEditing(record);
    form.resetFields();
    form.setFieldsValue(record ? {
      category: record.category,
      title: record.title,
      organization: record.organization,
      conclusion: record.conclusion,
      appraisal_date: record.appraisal_date || '',
      valid_until: record.valid_until || '',
      issues: record.issues,
      file_url: record.file_url,
    } : {
      category: 'appraisal', title: '', organization: '', conclusion: '',
      appraisal_date: '', valid_until: '', issues: '', file_url: '',
    });
    setEditorOpen(true);
  }

  async function save(values: AppraisalValues) {
    if (!siteId || saving) return;
    setSaving(true);
    try {
      const payload = {
        category: values.category,
        title: values.title.trim(),
        organization: values.organization?.trim() || '',
        conclusion: values.conclusion?.trim() || '',
        appraisal_date: values.appraisal_date || null,
        valid_until: values.valid_until || null,
        issues: values.issues?.trim() || '',
        file_url: values.file_url?.trim() || '',
      };
      if (editing) {
        await api(`/api/ops/appraisals/${editing.id}`, { method: 'PATCH', body: jsonBody(payload) });
      } else {
        await api('/api/ops/appraisals', { method: 'POST', body: jsonBody({ ...payload, site_id: siteId }) });
      }
      message.success(editing ? '档案已更新' : '档案已登记');
      setEditorOpen(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: ['profile-appraisals', siteId] }),
        client.invalidateQueries({ queryKey: ['profile-summary', siteId] }),
      ]);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  const gapKeys = new Set(gaps.map((gap) => gap.key));
  const hasRecordValidityGap = [...gapKeys].some((key) => key.startsWith('validity-'));
  const hasInformationGap = gapKeys.has('levels') || gapKeys.has('roles') || gapKeys.has('phones') || gapKeys.has('safety');
  const hasLedgerGap = gapKeys.has('ledger') || gapKeys.has('ledger-status');
  const hasAppraisalGap = canEdit && (gapKeys.has('appraisal') || gapKeys.has('validity'));

  const archiveTab = (
    <>
      <div className="profile-kpis">
        {kpis.map((item) => (
          <div className={`profile-kpi${item.danger ? ' is-danger' : ''}`} key={item.label}>
            <span>{item.label}</span>
            <strong>{item.value}</strong>
            <small>{item.note}</small>
          </div>
        ))}
      </div>

      <div className="profile-grid">
        <Card title="工程概况" extra={canEdit && <Button size="small" onClick={() => navigate('/settings')}>维护工程信息</Button>}>
          <Descriptions column={{ xs: 1, sm: 2 }} size="small">
            <Descriptions.Item label="水库编码">{site.code}</Descriptions.Item>
            <Descriptions.Item label="所在地区">{site.region || '未登记'}</Descriptions.Item>
            <Descriptions.Item label="所在河流">{site.river || '未登记'}</Descriptions.Item>
            <Descriptions.Item label="建成年份">{site.built_year || '未登记'}</Descriptions.Item>
            <Descriptions.Item label="管理单位">{site.manager || '未登记'}</Descriptions.Item>
            <Descriptions.Item label="工程类型">{reservoirTypeLabels[site.reservoir_type || ''] || site.reservoir_type || '未登记'}</Descriptions.Item>
            <Descriptions.Item label="集雨面积">{fmtLevel(site.catchment_area_km2, 'km²')}</Descriptions.Item>
            <Descriptions.Item label="水面面积">{fmtLevel(site.surface_area_km2, 'km²')}</Descriptions.Item>
          </Descriptions>
          <Typography.Title level={5}>特征水位</Typography.Title>
          <div className="profile-levels">
            {LEVEL_FIELDS.map((field) => (
              <div key={field.key} className={site[field.key] == null ? 'is-missing' : undefined}>
                <span>{field.label}</span>
                <strong>{fmtLevel(site[field.key])}</strong>
              </div>
            ))}
          </div>
          <Typography.Paragraph type="secondary" className="boundary-note">修改特征水位会立即影响预警判断和纳雨能力估算。</Typography.Paragraph>
        </Card>

        <div className="profile-side">
          <Card title="责任体系" extra={<Typography.Text type="secondary">{registeredRoles}/{RESPONSIBILITY_ROLES.length} 已登记</Typography.Text>}>
            <div className="profile-roles">
              {RESPONSIBILITY_ROLES.map((role) => {
                const person = site.responsibility?.[role.key];
                const phone = (person?.phone || '').trim();
                const tel = /^[\d+()\- ]{5,}$/.test(phone) ? phone.replace(/[^\d+]/g, '') : '';
                return (
                  <div className={`profile-role${person?.name ? '' : ' is-missing'}`} key={role.key}>
                    <div>
                      <strong>{person?.name || '未登记'}</strong>
                      <small>{role.label} · {person?.title || '职务未登记'}</small>
                    </div>
                    {phone
                      ? (tel ? <a href={`tel:${tel}`}>{phone}</a> : <span>{phone}</span>)
                      : <span className="is-muted">电话未登记</span>}
                  </div>
                );
              })}
            </div>
            <Typography.Paragraph type="secondary" className="boundary-note">责任人是检查必查项；人员变动后请及时在系统设置中更新。</Typography.Paragraph>
          </Card>

          <Card title="制度与台账" extra={canEdit && <Button size="small" onClick={() => navigate('/management')}>管理台账</Button>}>
            <QueryError error={ledger.error} retry={ledger.refetch} message="制度台账加载失败" />
            {!ledger.error && (
              <div className="profile-ledger">
                {LEDGER_CATEGORIES.map((category) => {
                  const items = (ledger.data || []).filter((record) => record.category === category.value);
                  const abnormal = items.filter((record) => record.status === 'expired' || record.status === 'missing').length;
                  return (
                    <div key={category.value} className={REQUIRED_LEDGER_CATEGORIES.includes(category.value) && !items.length ? 'is-missing' : undefined}>
                      <span>{category.label}</span>
                      <strong>{ledger.isLoading ? '—' : items.length}</strong>
                      {abnormal > 0 && <Tag color="error">{abnormal} 项异常</Tag>}
                    </div>
                  );
                })}
              </div>
            )}
            <Typography.Paragraph type="secondary" className="boundary-note">制度、预案、演练、培训等资料在“管理台账”维护；缺失项计入下方档案缺口。</Typography.Paragraph>
          </Card>
        </div>
      </div>

      <Card
        className="section-row"
        title="安全鉴定与除险加固"
        extra={canEdit && <Button size="small" icon={<PlusOutlined />} onClick={() => openEditor(null)}>登记档案</Button>}
      >
        <QueryError error={appraisals.error} retry={appraisals.refetch} message="档案记录加载失败，不能据此判断资料是否齐全" />
        {!appraisals.error && !appraisals.isLoading && !records.length && (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未登记注册登记、安全鉴定或除险加固资料">
            {canEdit && <Button type="primary" onClick={() => openEditor(null)}>登记第一份档案</Button>}
          </Empty>
        )}
        <div className="profile-record-groups">
          {groups.map((group) => (
            <section className="profile-record-group" key={group.value}>
              <Typography.Title level={5}>{group.label}<small>{group.records.length} 条</small></Typography.Title>
              {group.records.map((record) => {
                const validity = appraisalValidity(record.valid_until);
                const href = attachmentUrl(record.file_url);
                const showValidity = record.category === 'appraisal' || record.category === 'registration' || Boolean(record.valid_until);
                const meta = [
                  record.organization || '机构未登记',
                  record.appraisal_date ? `${categoryDateLabel(record.category)} ${record.appraisal_date}` : '日期未登记',
                ];
                if (showValidity) meta.push(record.valid_until ? `有效期至 ${record.valid_until}` : '有效期未登记');
                return (
                  <article className="profile-record" key={record.id}>
                    <div className="profile-record-main">
                      <div className="profile-record-title">
                        <strong>{record.title}</strong>
                        {record.conclusion && <Tag color={conclusionColor(record.conclusion)}>{record.conclusion}</Tag>}
                        {showValidity && <Tag color={validityColors[validity.state]}>{validity.label}</Tag>}
                      </div>
                      <div className="profile-record-meta">{meta.join(' · ')}</div>
                      {record.issues && <div className="profile-record-issues">存在问题：{record.issues}</div>}
                      <div className="profile-record-links">
                        {href
                          ? <Typography.Link href={href} target="_blank" rel="noreferrer">查看附件</Typography.Link>
                          : <Typography.Text type="secondary">无附件</Typography.Text>}
                      </div>
                    </div>
                    {canEdit && (
                      <Button
                        type="text"
                        size="small"
                        className="no-print"
                        icon={<EditOutlined />}
                        aria-label={`编辑 ${record.title}`}
                        onClick={() => openEditor(record)}
                      />
                    )}
                  </article>
                );
              })}
            </section>
          ))}
        </div>
      </Card>

      <Row gutter={[16, 16]} className="section-row">
        <Col xs={24} xl={12}>
          <Card title={`档案缺口 ${appraisalsKnown ? `${gaps.length}${ledgerKnown ? '' : '+'}` : '—'} 项`} extra={<Typography.Text type="secondary">缺口越少，检查越省事</Typography.Text>}>
            {!appraisalsKnown && <Alert type="warning" showIcon message="档案记录未取到，暂不能判断资料是否齐全" />}
            {appraisalsKnown && !ledgerKnown && <Alert type="warning" showIcon message="制度台账未取到，下表未包含制度、预案、演练、培训缺口" />}
            {appraisalsKnown && ledgerKnown && !gaps.length && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="资料齐全，未发现缺口" />}
            {appraisalsKnown && Boolean(gaps.length) && (
              <div className="profile-gaps">
                {gaps.map((gap) => (
                  <div className={`profile-gap is-${gap.kind}`} key={gap.key}>
                    <Tag color={gapColors[gap.kind]}>{gapLabels[gap.kind]}</Tag>
                    <div><strong>{gap.title}</strong><small>{gap.detail}</small></div>
                  </div>
                ))}
              </div>
            )}
            {(hasInformationGap || hasLedgerGap || hasAppraisalGap) && (
              <Space wrap className="profile-gap-actions no-print">
                {hasInformationGap && <Button size="small" onClick={() => navigate('/settings')}>完善工程信息</Button>}
                {hasLedgerGap && <Button size="small" onClick={() => navigate('/management')}>维护管理台账</Button>}
                {hasAppraisalGap && <Button size="small" onClick={() => openEditor(latest || null)}>{latest ? '更新鉴定' : '登记鉴定'}</Button>}
              </Space>
            )}
            {hasRecordValidityGap && (
              <Typography.Paragraph type="secondary" className="boundary-note no-print">单条证照或登记到期，请在上方对应记录右侧点“编辑”更新日期。</Typography.Paragraph>
            )}
            {gapKeys.has('attachment') && (
              <Typography.Paragraph type="secondary" className="boundary-note no-print">缺少附件的记录在上方对应条目右侧点“编辑”补链接。</Typography.Paragraph>
            )}
          </Card>
        </Col>
        <Col xs={24} xl={12}>
          <Card title="当前风险与处置">
            <QueryError error={overview.error} retry={overview.refetch} message="当前风险数量加载失败" />
            <div className="profile-risks">
              <button type="button" className={`profile-risk${overview.data?.open_alarms ? ' is-warn' : ''}`} onClick={() => navigate('/alarms')}>
                <span>未闭环预警</span>
                <strong>{overview.data?.open_alarms ?? '—'}</strong>
                <small>去预警处置</small>
              </button>
              <button type="button" className={`profile-risk${overview.data?.inspection_overdue_tasks ? ' is-warn' : ''}`} onClick={() => navigate('/inspection')}>
                <span>巡检待办</span>
                <strong>{overview.data?.inspection_open_tasks ?? '—'}</strong>
                <small>{overview.data?.inspection_overdue_tasks ? `其中逾期 ${overview.data.inspection_overdue_tasks} 项` : '去巡检工作台'}</small>
              </button>
              <button type="button" className={`profile-risk${overview.data?.hazards_open ? ' is-warn' : ''}`} onClick={() => navigate('/inspection')}>
                <span>未闭环隐患</span>
                <strong>{overview.data?.hazards_open ?? '—'}</strong>
                <small>查看隐患与整改</small>
              </button>
              <button type="button" className={`profile-risk${faultAssets ? ' is-warn' : ''}`} onClick={() => navigate('/operations')}>
                <span>资产故障</span>
                <strong>{summary.isError ? '—' : faultAssets ?? '—'}</strong>
                <small>{summary.isError ? '资产数据获取失败' : '去管护运维'}</small>
              </button>
            </div>
            <Typography.Paragraph type="secondary" className="boundary-note">运行数据只作处置入口；档案结论以上方鉴定记录和有效期为准。</Typography.Paragraph>
          </Card>
        </Col>
      </Row>

      <Typography.Paragraph className="profile-print-foot">
        {site.name} · 一库一档 · 数据生成于 {generatedAt || '—'}。
        未闭环预警 {overview.data?.open_alarms ?? '—'} 条，巡检待办 {overview.data?.inspection_open_tasks ?? '—'} 项（逾期 {overview.data?.inspection_overdue_tasks ?? '—'} 项），
        未闭环隐患 {overview.data?.hazards_open ?? '—'} 项，资产故障 {faultAssets ?? '—'} 项。由水库管理平台生成。
      </Typography.Paragraph>
    </>
  );

  return (
    <div className="page-wrap engineering-profile">
      <PageHeader
        title={`${site.name} · 一库一档`}
        description="登记信息、责任体系、安全鉴定与档案缺口；检查、交接时可直接打印"
        extra={<Space wrap>
          <Tag color="blue">{reservoirTypeLabels[site.reservoir_type || ''] || site.reservoir_type || '水库'}</Tag>
          {site.safety_category ? <Tag color="success">{site.safety_category}</Tag> : <Tag color="warning">安全类别未登记</Tag>}
          {appraisalsKnown
            ? (ledgerKnown
                ? (gaps.length ? <Tag color="warning">资料缺口 {gaps.length} 项</Tag> : <Tag color="success">资料齐全</Tag>)
                : <Tag color="warning">资料缺口 {gaps.length}+ 项</Tag>)
            : <Tag>资料状态未知</Tag>}
          <Button className="no-print" icon={<PrinterOutlined />} onClick={() => window.print()}>打印完整档案</Button>
        </Space>}
      />

      <Tabs
        activeKey={activeTab}
        onChange={(key) => setParams(key === 'capacity' ? { tab: 'capacity' } : {}, { replace: true })}
        items={[
          { key: 'archive', label: '档案', children: archiveTab },
          { key: 'capacity', label: '库容曲线', children: <CapacityPage embedded /> },
        ]}
      />

      <Modal
        title={editing ? '编辑档案记录' : '登记档案记录'}
        open={editorOpen}
        onCancel={() => setEditorOpen(false)}
        onOk={() => void form.submit()}
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        width={640}
        forceRender
      >
        <Form form={form} layout="vertical" onFinish={(values) => void save(values)}>
          <Row gutter={12}>
            <Col xs={24} sm={10}>
              <Form.Item name="category" label="档案类别" rules={[{ required: true, message: '请选择档案类别' }]}>
                <Select options={[...APPRAISAL_CATEGORIES]} />
              </Form.Item>
            </Col>
            <Col xs={24} sm={14}>
              <Form.Item name="title" label="标题" rules={[{ required: true, message: '请填写标题' }, { max: 128, message: '标题最多 128 字' }]}>
                <Input maxLength={128} placeholder={titlePlaceholder} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col xs={24} sm={12}><Form.Item name="organization" label={organizationLabel}><Input maxLength={128} /></Form.Item></Col>
            <Col xs={24} sm={12}><Form.Item name="conclusion" label="结论"><Input maxLength={128} placeholder="一类坝 / 二类坝 / 三类坝" /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col xs={24} sm={12}>
              <Form.Item name="appraisal_date" label={dateFieldLabel}><Input type="date" /></Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="valid_until"
                label="有效期至"
                dependencies={['appraisal_date']}
                rules={[{
                  validator: (_, value: string) => {
                    const start = form.getFieldValue('appraisal_date') as string | undefined;
                    if (value && start && value < start) return Promise.reject(new Error(`有效期不能早于${dateFieldLabel}`));
                    return Promise.resolve();
                  },
                }]}
              >
                <Input type="date" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="issues" label="存在问题"><Input.TextArea rows={3} maxLength={2000} /></Form.Item>
          <Form.Item name="file_url" label="附件链接" extra="同源路径如 /uploads/appraisals/2026.pdf，或 https:// 链接">
            <Input maxLength={255} placeholder="/uploads/appraisals/2026.pdf" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
