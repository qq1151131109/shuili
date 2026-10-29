import { DownloadOutlined, PlusOutlined, SettingOutlined, SaveOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Progress,
  Row,
  Segmented,
  Space,
  Statistic,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { useMemo, useState } from 'react';
import { api, exportCsv, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime } from '../../utils/display';
import './assessment.css';

type ItemStatus = 'scored' | 'no_data' | 'pending';

type ItemDetail = { label: string; value: string; status: string };

type AssessmentItem = {
  code: string;
  name: string;
  category: string;
  weight: number;
  method: 'auto' | 'manual';
  status: ItemStatus;
  rate: number | null;
  sample: number;
  score: number | null;
  basis: string;
  detail: ItemDetail[];
};

type Evaluation = {
  site_id: number;
  site_name: string;
  period: { start: string; end: string; days: number };
  total_score: number | null;
  grade: string;
  included_weight: number;
  total_weight: number;
  item_count: number;
  excluded_count: number;
  items: AssessmentItem[];
  generated_at: string;
  note: string;
};

type Indicator = {
  id: number;
  site_id: number;
  code: string;
  name: string;
  category: string;
  weight: number;
  method: 'auto' | 'manual';
  source_key: string;
  description: string;
  enabled: boolean;
  sort_order: number;
};

type RankingRow = {
  site_id: number;
  site_name: string;
  total_score: number | null;
  grade: string;
  item_count: number;
  excluded_count: number;
  included_weight: number;
  total_weight: number;
  display_score: number | null;
  comparable: boolean;
  rank: number | null;
};

type RunRow = {
  id: number;
  site_id: number;
  period_start: string;
  period_end: string;
  total_score: number;
  grade: string;
  included_weight: number;
  item_count: number;
  detail: AssessmentItem[];
  note: string;
  created_by: string;
  created_at: string;
};

const STATUS_TEXT: Record<ItemStatus, { text: string; color: string }> = {
  scored: { text: '已计入', color: 'success' },
  no_data: { text: '无数据', color: 'default' },
  pending: { text: '待人工评分', color: 'warning' },
};

const GRADE_COLOR: Record<string, string> = { 优秀: 'success', 良好: 'processing', 合格: 'gold', 待改进: 'error' };

const PRESETS = ['近 30 天', '本月', '上月', '自定义'] as const;
type Preset = (typeof PRESETS)[number];

function rangeOf(preset: Preset): [Dayjs, Dayjs] {
  const today = dayjs();
  if (preset === '本月') return [today.startOf('month'), today];
  if (preset === '上月') {
    const last = today.subtract(1, 'month');
    return [last.startOf('month'), last.endOf('month')];
  }
  return [today.subtract(29, 'day'), today];
}

function pct(rate: number | null): string {
  return rate == null ? '—' : `${(rate * 100).toFixed(1)}%`;
}

export function AssessmentPage() {
  const { siteId } = useSite();
  const activeSiteId = siteId ?? 0;
  const { user } = useAuth();
  const qc = useQueryClient();
  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const [preset, setPreset] = useState<Preset>('近 30 天');
  const [range, setRange] = useState<[Dayjs, Dayjs]>(() => rangeOf('近 30 天'));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [manualItem, setManualItem] = useState<AssessmentItem | null>(null);
  const [runDetail, setRunDetail] = useState<RunRow | null>(null);
  const [manualForm] = Form.useForm<{ score: number; note: string }>();

  const start = range[0].format('YYYY-MM-DD');
  const end = range[1].format('YYYY-MM-DD');

  const evaluation = useQuery({
    queryKey: ['assessment-eval', siteId, start, end],
    queryFn: () => api<Evaluation>(`/api/assessment/evaluate?site_id=${siteId}&start=${start}&end=${end}`),
    enabled: Boolean(siteId),
  });
  const indicators = useQuery({
    queryKey: ['assessment-indicators', siteId],
    queryFn: () => api<Indicator[]>(`/api/assessment/indicators?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const ranking = useQuery({
    queryKey: ['assessment-ranking', start, end],
    queryFn: () => api<{ sites: RankingRow[]; note: string; ranked_count: number }>(`/api/assessment/ranking?start=${start}&end=${end}`),
  });
  const runs = useQuery({
    queryKey: ['assessment-runs', siteId],
    queryFn: () => api<RunRow[]>(`/api/assessment/runs?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });

  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: ['assessment-eval'] });
    void qc.invalidateQueries({ queryKey: ['assessment-indicators'] });
    void qc.invalidateQueries({ queryKey: ['assessment-ranking'] });
    void qc.invalidateQueries({ queryKey: ['assessment-runs'] });
  };

  const deleteRun = useMutation({
    mutationFn: (id: number) => api(`/api/assessment/runs/${id}`, { method: 'DELETE' }),
    onSuccess: () => { message.success('历史存档已删除'); refreshAll(); },
    onError: (error) => message.error(error instanceof Error ? error.message : '删除失败'),
  });

  const saveRun = useMutation({
    mutationFn: () =>
      api<RunRow>('/api/assessment/runs', {
        method: 'POST',
        body: jsonBody({ site_id: siteId, period_start: start, period_end: end }),
      }),
    onSuccess: () => {
      message.success('本期考核结果已存档');
      refreshAll();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const saveManual = useMutation({
    mutationFn: (values: { score: number; note: string }) =>
      api('/api/assessment/manual', {
        method: 'PUT',
        body: jsonBody({
          site_id: siteId,
          code: manualItem?.code,
          period_start: start,
          period_end: end,
          score: values.score,
          note: values.note,
        }),
      }),
    onSuccess: () => {
      message.success('人工评分已保存');
      setManualItem(null);
      refreshAll();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const body = evaluation.data;
  const myRank = useMemo(() => ranking.data?.sites.find((row) => row.site_id === siteId), [ranking.data, siteId]);
  const multiSite = (ranking.data?.sites.length || 0) > 1;

  const saveRunBlocked = !body || body.total_score == null || body.included_weight <= 0;

  return (
    <div className="page-wrap">
      <PageHeader
        title="考核评价"
        description="按平台内留痕数据自动取分：到报率、预警响应与闭环、巡检、隐患、工单、值班、操作票。未接入或本期无样本的指标不计入总分。"
        extra={
          <Space wrap>
            <Segmented
              options={[...PRESETS]}
              value={preset}
              onChange={(value) => {
                const next = value as Preset;
                setPreset(next);
                if (next !== '自定义') setRange(rangeOf(next));
              }}
            />
            <DatePicker.RangePicker
              allowClear={false}
              value={range}
              onChange={(value) => {
                if (!value || !value[0] || !value[1]) return;
                setPreset('自定义');
                setRange([value[0], value[1]]);
              }}
              disabledDate={(current) => current && current > dayjs().endOf('day')}
            />
          </Space>
        }
      />

      {evaluation.isError && (
        <Alert
          type="error"
          showIcon
          message="考核结果加载失败"
          description={evaluation.error instanceof Error ? evaluation.error.message : '请求失败'}
        />
      )}

      <Card size="small" loading={evaluation.isLoading} className="assessment-summary">
        {body && (
          <Row gutter={[16, 16]} align="middle">
            <Col xs={12} xl={5}>
              <div className="assessment-score">
                <Statistic
                  title="本期总分"
                  value={body.total_score ?? '—'}
                  precision={body.total_score == null ? undefined : 1}
                  suffix={body.total_score == null ? undefined : '分'}
                  valueStyle={{ fontSize: 34, fontWeight: 700 }}
                />
                <Tag color={GRADE_COLOR[body.grade] || 'default'} className="assessment-grade">
                  {body.grade}
                </Tag>
              </div>
            </Col>
            <Col xs={12} xl={4}>
              <Statistic
                title="本次排名"
                value={
                  !multiSite
                    ? '单库'
                    : !myRank?.comparable
                      ? '数据不足'
                      : (ranking.data?.ranked_count ?? 0) <= 1
                        ? '唯一可排名'
                        : `第 ${myRank.rank} / ${ranking.data?.ranked_count ?? 0}`
                }
                valueStyle={{ fontSize: myRank && !myRank.comparable ? 20 : undefined }}
              />
            </Col>
            <Col xs={12} xl={5}>
              <Statistic
                title="计入权重"
                value={body.included_weight}
                suffix={`/ ${body.total_weight} 分`}
                valueStyle={{ fontSize: 20 }}
              />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                已计入 {body.item_count} 项，不计入 {body.excluded_count} 项
              </Typography.Text>
            </Col>
            <Col xs={12} xl={5}>
              <Statistic title="考核期间" value={`${body.period.days} 天`} valueStyle={{ fontSize: 20 }} />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {body.period.start} 至 {body.period.end}
              </Typography.Text>
            </Col>
            <Col xs={24} xl={5}>
              <Space direction="vertical" size={6} style={{ width: '100%' }}>
                <Button
                  type="primary"
                  icon={<SaveOutlined />}
                  disabled={!canManage || saveRunBlocked}
                  loading={saveRun.isPending}
                  onClick={() => saveRun.mutate()}
                  block
                >
                  保存本期结果
                </Button>
                <Button icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)} block>
                  指标与权重
                </Button>
              </Space>
            </Col>
          </Row>
        )}
        {body && (
          <Typography.Paragraph type="secondary" className="assessment-note">
            {body.note}
            {!canManage ? '（当前账号只能查看，不能保存或改分）' : ''}
          </Typography.Paragraph>
        )}
      </Card>

      <Card
        size="small"
        className="section-row"
        title="分项得分"
        extra={
          <Button
            icon={<DownloadOutlined />}
            disabled={!body?.items.length}
            onClick={() =>
              exportCsv(
                `考核评价-${body?.site_name || siteId}-${start}-${end}.csv`,
                ['类别', '指标', '权重', '得分', '达标率', '样本', '状态', '依据'],
                (body?.items || []).map((item) => [
                  item.category,
                  item.name,
                  item.weight,
                  item.score ?? '',
                  item.rate == null ? '' : `${(item.rate * 100).toFixed(1)}%`,
                  item.sample,
                  STATUS_TEXT[item.status].text,
                  item.basis,
                ]),
              )
            }
          >
            导出 CSV
          </Button>
        }
      >
        <Table<AssessmentItem>
          rowKey="code"
          size="small"
          loading={evaluation.isLoading}
          dataSource={body?.items || []}
          pagination={false}
          scroll={{ x: 900 }}
          locale={{ emptyText: '本期没有可评价的指标' }}
          expandable={{
            rowExpandable: (row) => row.detail.length > 0,
            expandedRowRender: (row) => (
              <Table<ItemDetail>
                rowKey={(detail) => `${detail.label}-${detail.value}`}
                size="small"
                pagination={false}
                dataSource={row.detail}
                columns={[
                  { title: '对象 / 时间', dataIndex: 'label', width: 150 },
                  { title: '情况', dataIndex: 'value' },
                  {
                    title: '判定',
                    dataIndex: 'status',
                    width: 90,
                    render: (value: string) => (
                      <Tag color={value === 'ok' ? 'success' : value === 'warn' ? 'warning' : 'error'}>
                        {value === 'ok' ? '达标' : value === 'warn' ? '未达标' : '缺失'}
                      </Tag>
                    ),
                  },
                ]}
              />
            ),
          }}
          columns={[
            {
              title: '指标',
              dataIndex: 'name',
              width: 248,
              render: (value: string, row) => (
                <Space direction="vertical" size={0}>
                  <Space size={6}>
                    <span>{value}</span>
                    <Tag style={{ marginInlineEnd: 0 }}>{row.category}</Tag>
                  </Space>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {row.method === 'manual' ? '人工评分' : '平台自动取分'}
                  </Typography.Text>
                </Space>
              ),
            },
            { title: '权重', dataIndex: 'weight', width: 66, align: 'right' as const },
            {
              title: '得分',
              dataIndex: 'score',
              width: 74,
              align: 'right' as const,
              render: (value: number | null) => (value == null ? '—' : value.toFixed(1)),
            },
            {
              title: '达标率',
              dataIndex: 'rate',
              width: 132,
              render: (value: number | null) =>
                value == null ? (
                  <Typography.Text type="secondary">—</Typography.Text>
                ) : (
                  <Progress
                    percent={Math.round(value * 1000) / 10}
                    size="small"
                    status="normal"
                    strokeColor={value >= 0.9 ? '#3f9e66' : value >= 0.7 ? '#168da2' : '#d4821f'}
                    showInfo
                  />
                ),
            },
            { title: '样本', dataIndex: 'sample', width: 62, align: 'right' as const },
            {
              title: '依据',
              dataIndex: 'basis',
              ellipsis: true,
              render: (value: string) => <Tooltip title={value}>{value}</Tooltip>,
            },
            {
              title: '状态',
              dataIndex: 'status',
              width: 104,
              render: (value: ItemStatus) => (
                <Tag color={STATUS_TEXT[value].color}>{STATUS_TEXT[value].text}</Tag>
              ),
            },
            {
              title: '操作',
              key: 'actions',
              width: 96,
              render: (_value, row) =>
                row.method === 'manual' && canManage ? (
                  <Button
                    type="link"
                    size="small"
                    onClick={() => {
                      manualForm.setFieldsValue({ score: row.score ?? 0, note: '' });
                      setManualItem(row);
                    }}
                  >
                    {row.status === 'pending' ? '评分' : '改分'}
                  </Button>
                ) : (
                  <Typography.Text type="secondary">—</Typography.Text>
                ),
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className="assessment-legend">
          达标率＝合格样本 ÷ 有效样本；「无数据」表示本期没有可计算样本，不计入总分也不扣分。展开行可看到具体哪些测站缺报、哪些预警超时未确认、哪些任务或工单逾期。
        </Typography.Paragraph>
      </Card>

      <Row gutter={[16, 16]} className="section-row">
        <Col xs={24} xl={14}>
          <Card size="small" title="多库排名" extra={<Typography.Text type="secondary">{`${start} 至 ${end}`}</Typography.Text>}>
            {ranking.isError ? (
              <Alert type="error" showIcon message="排名加载失败" description={ranking.error instanceof Error ? ranking.error.message : '请求失败'} />
            ) : (
              <Table<RankingRow>
                rowKey="site_id"
                size="small"
                loading={ranking.isLoading}
                dataSource={ranking.data?.sites || []}
                pagination={false}
                rowClassName={(row) => (row.site_id === siteId ? 'assessment-current-row' : '')}
                locale={{ emptyText: '当前账号没有可查看的水库' }}
                columns={[
                  {
                    title: '排名',
                    dataIndex: 'rank',
                    width: 62,
                    render: (value: number | null) => (value == null ? '—' : value),
                  },
                  { title: '水库', dataIndex: 'site_name', width: 160, ellipsis: true },
                  {
                    title: '总分',
                    dataIndex: 'display_score',
                    width: 80,
                    render: (value: number | null) => (value == null ? '—' : value.toFixed(1)),
                  },
                  {
                    title: '等级',
                    dataIndex: 'grade',
                    width: 112,
                    render: (value: string, row) =>
                      row.comparable ? (
                        <Tag color={GRADE_COLOR[value] || 'default'}>{value}</Tag>
                      ) : (
                        <Tag>数据不足</Tag>
                      ),
                  },
                  {
                    title: '计入 / 不计入',
                    width: 118,
                    render: (_v, row) => `${row.item_count} / ${row.excluded_count}`,
                  },
                  {
                    title: '说明',
                    width: 116,
                    render: (_v, row) =>
                      row.site_id === siteId ? (
                        <Typography.Text type="secondary">当前水库</Typography.Text>
                      ) : (
                        <Typography.Text type="secondary">
                          {row.comparable ? '切换水库查看' : '指标采样不足'}
                        </Typography.Text>
                      ),
                  },
                ]}
              />
            )}
            <Typography.Paragraph type="secondary" className="assessment-legend">
              {ranking.data?.note || '排名只包含当前账号有权查看的水库。'}
            </Typography.Paragraph>
          </Card>
        </Col>
        <Col xs={24} xl={10}>
          <Card size="small" title="历史存档" extra={<Typography.Text type="secondary">保存后不随后续数据变化</Typography.Text>}>
            {runs.isError ? (
              <Alert type="error" showIcon message="历史存档加载失败" description={runs.error instanceof Error ? runs.error.message : '请求失败'} />
            ) : (runs.data || []).length === 0 ? (
              <Empty description="还没有保存过考核结果" image={Empty.PRESENTED_IMAGE_SIMPLE} />
            ) : (
              <Table<RunRow>
                rowKey="id"
                size="small"
                loading={runs.isLoading}
                dataSource={runs.data || []}
                pagination={{ pageSize: 5, hideOnSinglePage: true }}
                columns={[
                  {
                    title: '期间',
                    width: 176,
                    render: (_v, row) => (
                      <Tooltip title={`${row.created_by || '—'} 于 ${formatBusinessTime(row.created_at)} 保存`}>
                        {`${row.period_start} 至 ${row.period_end}`}
                      </Tooltip>
                    ),
                  },
                  { title: '总分', dataIndex: 'total_score', width: 68, render: (value: number) => value.toFixed(1) },
                  {
                    title: '等级',
                    dataIndex: 'grade',
                    width: 78,
                    render: (value: string) => <Tag color={GRADE_COLOR[value] || 'default'}>{value}</Tag>,
                  },
                  {
                    title: '操作',
                    width: user?.role === 'admin' ? 118 : 62,
                    render: (_v, row) => (
                      <Space size={0}>
                        <Button type="link" size="small" onClick={() => setRunDetail(row)}>明细</Button>
                        {user?.role === 'admin' && (
                          <Button type="link" size="small" danger onClick={() => Modal.confirm({
                            title: '删除这条历史存档？',
                            content: `${row.period_start} 至 ${row.period_end} 的考核快照将被删除，不能恢复。`,
                            okText: '删除', okButtonProps: { danger: true }, cancelText: '取消',
                            onOk: () => deleteRun.mutate(row.id),
                          })}>删除</Button>
                        )}
                      </Space>
                    ),
                  },
                ]}
              />
            )}
          </Card>
        </Col>
      </Row>

      <Typography.Paragraph type="secondary" className="boundary-note">
        考核结果用于运行管理自查与内部排名，不替代主管部门的正式考核结论；指标与权重按本地办法调整后，历史存档不受影响。
      </Typography.Paragraph>

      <IndicatorSettingsModal
        open={settingsOpen}
        indicators={indicators.data || []}
        loading={indicators.isLoading}
        canManage={canManage}
        siteId={activeSiteId}
        onClose={() => setSettingsOpen(false)}
        onChanged={refreshAll}
      />

      <Modal
        open={Boolean(manualItem)}
        title={`人工评分 · ${manualItem?.name || ''}`}
        okText="保存评分"
        cancelText="取消"
        confirmLoading={saveManual.isPending}
        onCancel={() => setManualItem(null)}
        onOk={() => manualForm.submit()}
        destroyOnClose
      >
        <Form form={manualForm} layout="vertical" onFinish={(values) => saveManual.mutate(values)} preserve={false}>
          <Form.Item name="score" label={`得分（满分 ${manualItem?.weight ?? 0} 分）`} rules={[{ required: true, message: '请填写得分' }]}>
            <InputNumber min={0} max={manualItem?.weight ?? 0} step={0.5} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="note" label="评分依据" rules={[{ required: true, message: '请填写评分依据' }]}>
            <Input.TextArea rows={3} maxLength={2000} showCount placeholder="例如：档案齐全，制度已上墙，预案未演练。" />
          </Form.Item>
          <Typography.Text type="secondary">
            人工项不会因为评分被"自动补分"；依据会写入页面明细与 CSV 导出，作为考核留痕。
          </Typography.Text>
        </Form>
      </Modal>

      <Modal
        open={Boolean(runDetail)}
        title={runDetail ? `考核明细 · ${runDetail.period_start} 至 ${runDetail.period_end}` : ''}
        footer={null}
        width={820}
        onCancel={() => setRunDetail(null)}
      >
        {runDetail && (
          <>
            <Space wrap style={{ marginBottom: 12 }}>
              <Tag color={GRADE_COLOR[runDetail.grade] || 'default'}>{runDetail.grade}</Tag>
              <Typography.Text strong>{runDetail.total_score.toFixed(1)} 分</Typography.Text>
              <Typography.Text type="secondary">
                计入 {runDetail.item_count} 项 / {runDetail.included_weight} 分权重 · {runDetail.created_by} ·{' '}
                {formatBusinessTime(runDetail.created_at)}
              </Typography.Text>
            </Space>
            <Table<AssessmentItem>
              rowKey="code"
              size="small"
              pagination={false}
              dataSource={runDetail.detail}
              scroll={{ x: 700 }}
              columns={[
                { title: '类别', dataIndex: 'category', width: 88 },
                { title: '指标', dataIndex: 'name', width: 190 },
                { title: '权重', dataIndex: 'weight', width: 64 },
                { title: '得分', dataIndex: 'score', width: 70, render: (value: number | null) => (value == null ? '—' : value.toFixed(1)) },
                { title: '达标率', dataIndex: 'rate', width: 82, render: (value: number | null) => pct(value) },
                { title: '依据', dataIndex: 'basis', ellipsis: true },
              ]}
            />
            {runDetail.note && (
              <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>
                备注：{runDetail.note}
              </Typography.Paragraph>
            )}
          </>
        )}
      </Modal>

    </div>
  );
}

function IndicatorSettingsModal({
  open,
  indicators,
  loading,
  canManage,
  siteId,
  onClose,
  onChanged,
}: {
  open: boolean;
  indicators: Indicator[];
  loading: boolean;
  canManage: boolean;
  siteId: number;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [form] = Form.useForm<{ name: string; weight: number; description: string }>();

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: Record<string, unknown> }) =>
      api<Indicator>(`/api/assessment/indicators/${id}`, { method: 'PATCH', body: jsonBody(patch) }),
    onSuccess: () => onChanged(),
    onError: (error: Error) => message.error(error.message),
  });

  const create = useMutation({
    mutationFn: (values: { name: string; weight: number; description: string }) =>
      api<Indicator>('/api/assessment/indicators', {
        method: 'POST',
        body: jsonBody({
          site_id: siteId,
          code: `local_${Date.now().toString(36)}`,
          name: values.name,
          category: '档案制度',
          weight: values.weight,
          method: 'manual',
          source_key: 'manual',
          description: values.description || '',
        }),
      }),
    onSuccess: () => {
      message.success('已新增人工指标');
      setAdding(false);
      form.resetFields();
      onChanged();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/assessment/indicators/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      message.success('已删除自定义指标');
      onChanged();
    },
    onError: (error: Error) => message.error(error.message),
  });

  const total = indicators.filter((row) => row.enabled).reduce((sum, row) => sum + row.weight, 0);

  return (
    <Modal open={open} title="考核指标与权重" footer={null} width={840} onCancel={onClose}>
      <Alert
        type="info"
        showIcon
        message={`当前启用指标权重合计 ${total} 分`}
        description="默认模板是平台口径，不是任何省级考核办法的复刻；可按本地办法调整权重或停用指标。自动项的口径由平台代码保证，不能人工改分。"
        style={{ marginBottom: 12 }}
      />
      <Table<Indicator>
        rowKey="id"
        size="small"
        loading={loading}
        pagination={false}
        dataSource={indicators}
        scroll={{ x: 760 }}
        columns={[
          {
            title: '指标',
            dataIndex: 'name',
            render: (value: string, row) => (
              <Space direction="vertical" size={0}>
                <span>{value}</span>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {row.description}
                </Typography.Text>
              </Space>
            ),
          },
          { title: '类别', dataIndex: 'category', width: 92 },
          {
            title: '权重',
            dataIndex: 'weight',
            width: 92,
            render: (value: number, row) => (
              <InputNumber
                size="small"
                min={0}
                max={100}
                step={1}
                value={value}
                disabled={!canManage}
                onChange={(next) => {
                  if (next == null || next === value) return;
                  update.mutate({ id: row.id, patch: { weight: next } });
                }}
                style={{ width: 70 }}
              />
            ),
          },
          {
            title: '方式',
            dataIndex: 'method',
            width: 92,
            render: (value: string) => <Tag>{value === 'manual' ? '人工' : '自动'}</Tag>,
          },
          {
            title: '启用',
            dataIndex: 'enabled',
            width: 64,
            render: (value: boolean, row) => (
              <Switch
                size="small"
                checked={value}
                disabled={!canManage}
                onChange={(next) => update.mutate({ id: row.id, patch: { enabled: next } })}
              />
            ),
          },
          {
            title: '操作',
            width: 72,
            render: (_v, row) =>
              row.method === 'manual' && canManage ? (
                <Button
                  type="link"
                  danger
                  size="small"
                  onClick={() =>
                    Modal.confirm({
                      title: `删除指标「${row.name}」？`,
                      content: '删除后历史存档保留原明细，但后续考核不再计算该项。',
                      okText: '删除',
                      cancelText: '取消',
                      okButtonProps: { danger: true },
                      onOk: () => remove.mutate(row.id),
                    })
                  }
                >
                  删除
                </Button>
              ) : (
                <Typography.Text type="secondary">—</Typography.Text>
              ),
          },
        ]}
      />
      {canManage && (
        <div className="assessment-add-indicator">
          {adding ? (
            <Form form={form} layout="inline" onFinish={(values) => create.mutate(values)}>
              <Form.Item name="name" rules={[{ required: true, message: '请填写指标名称' }]}>
                <Input placeholder="指标名称" maxLength={64} style={{ width: 200 }} />
              </Form.Item>
              <Form.Item name="weight" rules={[{ required: true, message: '请填写权重' }]}>
                <InputNumber placeholder="权重" min={0} max={100} style={{ width: 90 }} />
              </Form.Item>
              <Form.Item name="description">
                <Input placeholder="评分说明（可选）" maxLength={200} style={{ width: 220 }} />
              </Form.Item>
              <Space>
                <Button type="primary" htmlType="submit" loading={create.isPending}>
                  新增
                </Button>
                <Button onClick={() => setAdding(false)}>取消</Button>
              </Space>
            </Form>
          ) : (
            <Button icon={<PlusOutlined />} onClick={() => setAdding(true)}>
              新增人工指标
            </Button>
          )}
        </div>
      )}
    </Modal>
  );
}

