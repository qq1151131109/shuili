import { DownloadOutlined, ReloadOutlined, SendOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, DatePicker, Modal, Row, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import dayjs from 'dayjs';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { api, download } from '../../api/client';
import { enumLabel, formatBusinessTime } from '../../utils/display';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';

type ReportFile = { key: string; title: string; note: string; path: string; name: string };

export function ReportsPage() {
  const { siteId, stations } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [month, setMonth] = useState(dayjs());

  const water = stations.find((s) => s.metric === 'water_level');
  const rain = stations.find((s) => s.metric === 'rainfall');
  const year = month.year();
  const monthNo = month.month() + 1;

  const status = useQuery({ queryKey: ['reporting-status', siteId], queryFn: () => api<any>(`/api/reporting/status?site_id=${siteId}`), enabled: Boolean(siteId) });
  const logs = useQuery({ queryKey: ['reporting-logs', siteId], queryFn: () => api<any[]>(`/api/reporting/logs?site_id=${siteId}&limit=20`), enabled: Boolean(siteId) });
  const canPush = user?.role === 'admin' || user?.role === 'manager';

  const groups = useMemo<{ key: string; title: string; description: string; files: ReportFile[] }[]>(() => [
    {
      key: 'monthly',
      title: '水情月报',
      description: `${year} 年 ${monthNo} 月 · 按月归档，可作为值班与上报底稿`,
      files: [
        { key: 'water', title: '水位月报', note: '逐日最低 / 最高 / 平均 / 日末水位', path: water ? `/api/reports/water-level.xlsx?site_id=${siteId}&station_id=${water.id}&year=${year}&month=${monthNo}` : '', name: '水位月报.xlsx' },
        { key: 'rain', title: '雨量月报', note: '逐日雨量与样本数', path: rain ? `/api/reports/rainfall.xlsx?site_id=${siteId}&station_id=${rain.id}&year=${year}&month=${monthNo}` : '', name: '雨量月报.xlsx' },
        { key: 'hydrology', title: '水情月报 HTML', note: '雨情 / 水情 / 预报误差 / 纳雨能力', path: `/api/reports/hydrology.html?site_id=${siteId}&year=${year}&month=${monthNo}`, name: '水情月报.html' },
        { key: 'hydrologyDocx', title: '水情月报 Word', note: '可直接编辑和签批', path: `/api/reports/hydrology.docx?site_id=${siteId}&year=${year}&month=${monthNo}`, name: '水情月报.docx' },
      ],
    },
    {
      key: 'archive',
      title: '整编与安全',
      description: '整编交付与安全监测汇总',
      files: [
        { key: 'integrity', title: '整编报告 HTML', note: `${year} 年 ${monthNo} 月 · 资料整编`, path: `/api/reports/integrity.html?site_id=${siteId}&year=${year}&month=${monthNo}`, name: '整编报告.html' },
        { key: 'integrityDocx', title: '整编报告 Word', note: `${year} 年 ${monthNo} 月 · Word`, path: `/api/reports/integrity.docx?site_id=${siteId}&year=${year}&month=${monthNo}`, name: '整编报告.docx' },
        { key: 'safety', title: '安全监测汇总', note: '全部有效观测 · Excel', path: `/api/reports/safety.xlsx?site_id=${siteId}`, name: '安全监测汇总.xlsx' },
      ],
    },
    {
      key: 'ledger',
      title: '运行台账',
      description: '调度指令、闸门操作、放水记录、应急响应四张表',
      files: [
        { key: 'operations', title: '运行台账 Excel', note: '调度 / 闸门 / 放水 / 应急 · 四个工作表', path: `/api/reports/operations.xlsx?site_id=${siteId}&year=${year}&month=${monthNo}`, name: '运行台账.xlsx' },
      ],
    },
    {
      key: 'topics',
      title: '专题台账',
      description: '督查、病险、降等、白蚁、入侵与溃坝下游对象',
      files: [
        { key: 'topics', title: '专题台账 Excel', note: '督查问题 / 病险认定 / 降等报废 / 白蚁检查 / 入侵告警 / 下游对象 · 六个工作表', path: `/api/reports/topics.xlsx?site_id=${siteId}&year=${year}&month=${monthNo}`, name: '专题台账.xlsx' },
      ],
    },
  ], [siteId, water, rain, year, monthNo]);

  async function push(path: string, title: string) {
    Modal.confirm({
      title,
      content: '将把当前水库的水情数据发送到已配置的上级平台；发送后无法撤回，请确认接收地址和内容无误。',
      okText: '确认发送',
      cancelText: '返回',
      onOk: async () => {
        try {
          await api(path, { method: 'POST' });
          message.success('上报请求已提交');
          await qc.invalidateQueries({ queryKey: ['reporting-status', siteId] });
          await qc.invalidateQueries({ queryKey: ['reporting-logs', siteId] });
        } catch (error) {
          message.error(error instanceof Error ? error.message : '操作失败');
        }
      },
    });
  }

  return (
    <div className="page-wrap">
      <PageHeader
        title="报表与上报"
        description="水情月报、整编交付、运行台账与省市平台上报；未配置的通道不显示为已发送"
        extra={<Space><Typography.Text>统计月份</Typography.Text><DatePicker picker="month" value={month} onChange={(value) => value && setMonth(value)} allowClear={false} /></Space>}
      />

      {groups.map((group) => (
        <Card key={group.key} size="small" className="section-row" title={group.title} extra={<Typography.Text type="secondary">{group.description}</Typography.Text>}>
          <Row gutter={[12, 12]}>
            {group.files.map((file) => (
              <Col xs={24} md={12} xl={6} key={file.key}>
                <Card size="small" title={file.title} extra={<Button size="small" disabled={!file.path} icon={<DownloadOutlined />} onClick={() => void download(file.path, file.name)}>下载</Button>}>
                  <Typography.Text type="secondary">{file.path ? file.note : '未找到对应指标测站，暂不能生成。'}</Typography.Text>
                </Card>
              </Col>
            ))}
          </Row>
        </Card>
      ))}

      <Card
        className="section-row"
        size="small"
        title="省市平台上报"
        extra={canPush && <Space wrap>
          <Button icon={<SendOutlined />} disabled={!status.data?.enabled || !status.data?.url_configured} onClick={() => void push(`/api/reporting/push?site_id=${siteId}`, '立即上报')}>立即上报</Button>
          <Button icon={<ReloadOutlined />} disabled={!status.data?.enabled || !status.data?.url_configured || !status.data?.failed} onClick={() => void push(`/api/reporting/retry?site_id=${siteId}`, '重试失败批次')}>重试失败批次</Button>
        </Space>}
      >
        {status.isError ? <Alert type="error" message="上报状态加载失败" showIcon /> : (
          <Row gutter={[16, 16]}>
            {[['enabled', '已启用'], ['url_configured', '已配置地址'], ['signed', '签名配置'], ['pending', '待上报'], ['failed', '失败'], ['sent', '已发送']].map(([key, title]) => (
              <Col xs={12} md={8} xl={4} key={key}><Statistic title={title} value={status.data?.[key] === true ? '是' : status.data?.[key] === false ? '否' : status.data?.[key] ?? 0} /></Col>
            ))}
            <Col span={24}><Alert type={!status.data?.enabled || !status.data?.url_configured ? 'warning' : 'info'} showIcon message={!status.data?.enabled || !status.data?.url_configured ? '上报未启用或接收地址未配置，暂不能发送。' : status.data?.note || '上报状态已读取'} /></Col>
          </Row>
        )}
      </Card>

      <Card className="section-row" size="small" title="上报日志" loading={logs.isLoading}>
        <Table
          rowKey="id"
          size="small"
          dataSource={logs.data || []}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            { title: '批次', dataIndex: 'batch_id' },
            { title: '目标', dataIndex: 'target' },
            { title: '条数', dataIndex: 'item_count', width: 80 },
            { title: '状态', dataIndex: 'status', width: 100, render: (value) => <Tag color={value === 'sent' ? 'success' : value === 'failed' ? 'error' : 'default'}>{enumLabel(value)}</Tag> },
            { title: '错误', dataIndex: 'error', render: (value) => value || '—' },
            { title: '时间', dataIndex: 'created_at', width: 170, render: (value) => value ? formatBusinessTime(value) : '—' },
          ]}
          locale={{ emptyText: logs.isError ? '上报日志加载失败' : '尚无上报记录' }}
        />
      </Card>
    </div>
  );
}
