import { Alert, Button, Card, Col, Empty, Form, Input, Modal, Row, Select, Space, Statistic, Switch, Table, Tabs, Tag, Typography, Upload, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { DownloadOutlined, EditOutlined, PlusOutlined, UploadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useSite } from '../../sites/SiteProvider';
import type { Asset, Station } from '../../types/api';
import { enumLabel, formatBusinessTime, formatValue } from '../../utils/display';

type IngestBatch = {
  id: number;
  batch_id: string;
  site_id: number;
  station_id: number;
  source: string;
  accepted: number;
  duplicates: number;
  rejected: number;
  first_ts: string | null;
  last_ts: string | null;
  created_at: string;
};

type VideoPlatform = {
  provider: string;
  configured: boolean;
  live: boolean;
  ptz: boolean;
  note: string;
};

type VideoChannel = {
  id: number;
  station_id: number | null;
  code: string;
  name: string;
  source_type: string;
  channel_ref: string;
  vendor: string;
  model: string;
  status: string;
  ptz_supported: boolean;
  presets: Array<Record<string, unknown>>;
  last_frame_at: string | null;
  preview_video_path: string;
  note: string;
};

const CHANNEL_STATUS: Record<string, { text: string; color: string }> = {
  not_configured: { text: '未接入', color: 'default' },
  online: { text: '在线', color: 'success' },
  offline: { text: '离线', color: 'error' },
  frozen: { text: '画面冻结', color: 'warning' },
};

const SOURCE_TYPE: Record<string, string> = {
  gb28181: 'GB28181', onvif: 'ONVIF', rtsp: 'RTSP', sample: '离线样图', not_configured: '未配置',
};

function stationsById(stations: Station[] | undefined): Map<number, Station> {
  return new Map((stations || []).map((station) => [station.id, station]));
}

export function DevicesPage() {
  const { siteId } = useSite();
  const assets = useQuery({
    queryKey: ['devices-assets', siteId],
    queryFn: () => api<Asset[]>(`/api/ops/assets?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const stations = useQuery({
    queryKey: ['devices-stations', siteId],
    queryFn: () => api<Station[]>(`/api/stations?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const online = (stations.data || []).filter((station) => station.online || station.status === 'online').length;
  const soon = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  const due = (assets.data || []).filter((asset) => asset.next_check_at && new Date(asset.next_check_at) <= soon).length;

  return (
    <div className="page-wrap">
      <PageHeader title="设备运行监控" description="测站在线状态与资产巡检到期情况。" />
      <Row gutter={[12, 12]}>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="工程资产" value={assets.data?.length || 0} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="测站总数" value={stations.data?.length || 0} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="在线测站" value={online} suffix={`/ ${stations.data?.length || 0}`} /></Card></Col>
        <Col xs={12} xl={6}><Card size="small"><Statistic title="30 天内到期检查" value={due} /></Card></Col>
      </Row>
      {assets.isError ? <Alert className="section-row" type="error" showIcon message="资产加载失败" /> : (
        <Card size="small" title={`工程资产 ${assets.data?.length || 0} 项`} className="section-row">
          <Table
            rowKey="id"
            size="small"
            loading={assets.isLoading}
            dataSource={assets.data || []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: 900 }}
            columns={[
              { title: '资产', dataIndex: 'name', render: (value, row) => <Space direction="vertical" size={0}><span>{value}</span><Typography.Text type="secondary">{row.code}</Typography.Text></Space> },
              { title: '类别', dataIndex: 'category', width: 100, render: (value) => enumLabel(value) },
              { title: '状态', dataIndex: 'status', width: 100, render: (value) => <Tag>{enumLabel(value)}</Tag> },
              { title: '位置', dataIndex: 'location', render: (value) => value || '—' },
              { title: '责任人', dataIndex: 'responsible', width: 110, render: (value) => value || '—' },
              { title: '下次检查', dataIndex: 'next_check_at', width: 165, render: (value) => value ? formatBusinessTime(value) : '未安排' },
            ]}
            locale={{ emptyText: '尚未登记工程资产' }}
          />
        </Card>
      )}
    </div>
  );
}

export function StationsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canImport = user?.role === 'admin' || user?.role === 'manager';
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const stations = useQuery({
    queryKey: ['devices-stations', siteId],
    queryFn: () => api<Station[]>(`/api/stations?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });

  async function downloadTemplate() {
    try {
      const data = await api<{ filename: string; content: string; fields: string[] }>('/api/stations/import-template');
      const blob = new Blob([data.content], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = data.filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '模板下载失败');
    }
  }

  async function previewImport(file: File) {
    setImportFile(file);
    setImportPreview(null);
    try {
      const body = new FormData();
      body.append('file', file);
      const data = await api<any>(`/api/stations/import?site_id=${siteId}&dry_run=true`, { method: 'POST', body });
      setImportPreview(data);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '校验失败');
      setImportFile(null);
    }
  }

  async function confirmImport() {
    if (!importFile) return;
    setImporting(true);
    try {
      const body = new FormData();
      body.append('file', importFile);
      const data = await api<any>(`/api/stations/import?site_id=${siteId}`, { method: 'POST', body });
      message.success(`导入完成：新增 ${data.created} 个，更新 ${data.updated} 个`);
      setImportFile(null);
      setImportPreview(null);
      await qc.invalidateQueries({ queryKey: ['devices-stations', siteId] });
    } catch (error) {
      message.error(error instanceof Error ? error.message : '导入失败');
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className={embedded ? undefined : 'page-wrap'}>
      {embedded ? (
        <Space wrap style={{ marginBottom: 12 }}>
          {canImport && <><Button icon={<DownloadOutlined />} onClick={() => void downloadTemplate()}>下载模板</Button><Upload showUploadList={false} accept=".csv" beforeUpload={(file) => { void previewImport(file); return false; }}><Button icon={<UploadOutlined />}>批量导入</Button></Upload></>}
          <Typography.Text type="secondary">测站编码、监测指标、量程与最近上报时间；支持 CSV 批量导入。</Typography.Text>
        </Space>
      ) : (
        <PageHeader
          title="测站管理"
          description="测站编码、监测指标、量程与最近上报时间；支持 CSV 批量导入"
          extra={canImport && <Space wrap><Button icon={<DownloadOutlined />} onClick={() => void downloadTemplate()}>下载模板</Button><Upload showUploadList={false} accept=".csv" beforeUpload={(file) => { void previewImport(file); return false; }}><Button icon={<UploadOutlined />}>批量导入</Button></Upload></Space>}
        />
      )}
      {stations.isError ? <Alert type="error" showIcon message="测站加载失败" /> : (
        <Card size="small" title={`测站 ${stations.data?.length || 0} 个`}>
          <Table
            rowKey="id"
            size="small"
            loading={stations.isLoading}
            dataSource={stations.data || []}
            pagination={{ pageSize: 12, hideOnSinglePage: true }}
            scroll={{ x: 1000 }}
            columns={[
              { title: '编码', dataIndex: 'code', width: 130 },
              { title: '名称', dataIndex: 'name', width: 160 },
              { title: '监测指标', dataIndex: 'metric', width: 110, render: (value, row) => enumLabel(row.metric_label || value) },
              { title: '单位', dataIndex: 'unit', width: 80, render: (value) => value || '—' },
              { title: '量程', width: 130, render: (_v, row) => row.range_min == null && row.range_max == null ? '—' : `${formatValue(row.range_min, 2)} ~ ${formatValue(row.range_max, 2)}` },
              { title: '状态', dataIndex: 'status', width: 90, render: (value, row) => <Tag color={row.online || value === 'online' ? 'success' : 'default'}>{row.online || value === 'online' ? '在线' : '离线'}</Tag> },
              { title: '最近上报', dataIndex: 'last_seen_at', width: 150, render: (value) => value ? formatBusinessTime(value) : '无' },
              { title: '安装日期', dataIndex: 'install_date', width: 120, render: (value) => value ? formatBusinessTime(value) : '—' },
            ]}
            locale={{ emptyText: '尚未登记测站' }}
          />
        </Card>
      )}
      <Modal title="批量导入测站" open={Boolean(importFile)} onCancel={() => { setImportFile(null); setImportPreview(null); }} onOk={() => void confirmImport()} okText="确认导入" cancelText="取消" confirmLoading={importing} okButtonProps={{ disabled: !importPreview || (importPreview.errors?.length || 0) > 0 }} width={640}>
        <Typography.Paragraph type="secondary">先校验、再写入。文件内编码重复、字段格式错误会逐行列出；有错误时不能导入。</Typography.Paragraph>
        {!importPreview ? <Alert type="info" showIcon message="正在校验文件…" /> : (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Row gutter={12}>
              <Col span={8}><Statistic title="新增" value={importPreview.created} /></Col>
              <Col span={8}><Statistic title="更新" value={importPreview.updated} /></Col>
              <Col span={8}><Statistic title="错误行" value={importPreview.errors?.length || 0} valueStyle={{ color: importPreview.errors?.length ? '#bd3d39' : undefined }} /></Col>
            </Row>
            {importPreview.errors?.length ? <Table rowKey="row" size="small" pagination={{ pageSize: 6 }} dataSource={importPreview.errors} columns={[{ title: '行号', dataIndex: 'row', width: 80 }, { title: '原因', dataIndex: 'message' }]} /> : <Alert type="success" showIcon message="校验通过，可确认导入" />}
          </Space>
        )}
      </Modal>
    </div>
  );
}

function batchSummary(rows: IngestBatch[]) {
  return rows.reduce((acc, row) => ({
    accepted: acc.accepted + row.accepted,
    duplicates: acc.duplicates + row.duplicates,
    rejected: acc.rejected + row.rejected,
  }), { accepted: 0, duplicates: 0, rejected: 0 });
}

export function IngestPage({ initialTab = 'batches', embedded = false }: { initialTab?: 'batches' | 'rejected'; embedded?: boolean } = {}) {
  const { siteId } = useSite();
  const [tab, setTab] = useState<string>(initialTab);
  const batches = useQuery({
    queryKey: ['ingest-batches', siteId],
    queryFn: () => api<IngestBatch[]>(`/api/ingest/batches?site_id=${siteId}&limit=200`),
    enabled: Boolean(siteId),
  });
  const stations = useQuery({
    queryKey: ['devices-stations', siteId],
    queryFn: () => api<Station[]>(`/api/stations?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const names = stationsById(stations.data);
  const rows = batches.data || [];
  const rejectedRows = rows.filter((row) => row.rejected > 0);
  const rejectedTotal = rejectedRows.reduce((sum, row) => sum + row.rejected, 0);
  const sum = batchSummary(rows);
  return (
    <div className={embedded ? undefined : 'page-wrap'}>
      {!embedded && <PageHeader title="数据接入" description="SL651、接口与批量接入的批次、重复和拦截统计；原始报文在“水情监测”查看。" extra={<Tag>共 {rows.length} 个批次</Tag>} />}
      {batches.isError ? <Alert type="error" showIcon message="接入批次加载失败" /> : (
        <>
          <Row gutter={[12, 12]}>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="接入批次" value={rows.length} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="接收" value={sum.accepted} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="重复" value={sum.duplicates} /></Card></Col>
            <Col xs={12} xl={6}><Card size="small"><Statistic title="拦截" value={sum.rejected} valueStyle={{ color: sum.rejected ? '#bd3d39' : undefined }} /></Card></Col>
          </Row>
          <Card className="section-row" size="small">
            <Tabs
              activeKey={tab}
              onChange={setTab}
              items={[
                {
                  key: 'batches',
                  label: `批次列表 ${rows.length}`,
                  children: (
                    <Table
                      rowKey="id"
                      size="small"
                      loading={batches.isLoading}
                      dataSource={rows}
                      pagination={{ pageSize: 10, hideOnSinglePage: true }}
                      scroll={{ x: 1000 }}
                      columns={[
                        { title: '批次号', dataIndex: 'batch_id', width: 190 },
                        { title: '来源', dataIndex: 'source', width: 110, render: (value) => enumLabel(value) },
                        { title: '测站', dataIndex: 'station_id', width: 160, render: (value) => names.get(value)?.name || `#${value}` },
                        { title: '接收', dataIndex: 'accepted', width: 80 },
                        { title: '重复', dataIndex: 'duplicates', width: 80 },
                        { title: '拦截', dataIndex: 'rejected', width: 80 },
                        { title: '数据时间', width: 230, render: (_v, row) => row.first_ts ? `${formatBusinessTime(row.first_ts)} ~ ${formatBusinessTime(row.last_ts)}` : '—' },
                        { title: '接收时间', dataIndex: 'created_at', width: 150, render: (value) => formatBusinessTime(value) },
                      ]}
                      locale={{ emptyText: '尚无监测信息接入批次' }}
                    />
                  ),
                },
                {
                  key: 'rejected',
                  label: `拦截数据 ${rejectedTotal}`,
                  children: (
                    <>
                      <Typography.Paragraph type="secondary">只统计被拦截的记录数；平台不保存被拒绝的原始报文，避免脏数据进入监测主链。</Typography.Paragraph>
                      <Table
                        rowKey="id"
                        size="small"
                        loading={batches.isLoading}
                        dataSource={rejectedRows}
                        pagination={{ pageSize: 10, hideOnSinglePage: true }}
                        columns={[
                          { title: '批次号', dataIndex: 'batch_id', width: 200 },
                          { title: '来源', dataIndex: 'source', width: 120, render: (value) => enumLabel(value) },
                          { title: '拦截条数', dataIndex: 'rejected', width: 110 },
                          { title: '接收条数', dataIndex: 'accepted', width: 110 },
                          { title: '接收时间', dataIndex: 'created_at', width: 160, render: (value) => formatBusinessTime(value) },
                        ]}
                        locale={{ emptyText: '没有拦截记录' }}
                      />
                    </>
                  ),
                },
              ]}
            />
          </Card>
        </>
      )}
    </div>
  );
}

/** 测站与接入：测站台账与数据接入合并页，旧路由 /devices/stations、/devices/ingest 分别预选对应 tab。 */
export function StationsIngestPage({ tab = 'stations' }: { tab?: 'stations' | 'ingest' }) {
  const navigate = useNavigate();
  return (
    <div className="page-wrap">
      <PageHeader title="测站与接入" description="测站台账、CSV 批量导入与 SL651/接口/批量接入的批次统计。" />
      <Tabs
        defaultActiveKey={tab}
        onChange={(key) => navigate(key === 'ingest' ? '/devices/ingest' : '/devices/stations', { replace: true })}
        items={[
          { key: 'stations', label: '测站管理', children: <StationsPage embedded /> },
          { key: 'ingest', label: '数据接入', children: <IngestPage embedded /> },
        ]}
      />
    </div>
  );
}

export function ReportingPage() {
  return <IngestPage initialTab="batches" />;
}

export function RejectedPage() {
  return <IngestPage initialTab="rejected" />;
}

export function VideoChannelsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { siteId } = useSite();
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'manager';
  const [editing, setEditing] = useState<VideoChannel | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [preview, setPreview] = useState<VideoChannel | null>(null);
  const [form] = Form.useForm();

  const channels = useQuery({
    queryKey: ['video-channels', siteId],
    queryFn: () => api<VideoChannel[]>(`/api/video-gauge/channels?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const stations = useQuery({
    queryKey: ['devices-stations', siteId],
    queryFn: () => api<Station[]>(`/api/stations?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const platform = useQuery({
    queryKey: ['video-platform'],
    queryFn: () => api<VideoPlatform>('/api/video-gauge/platform'),
    staleTime: 300_000,
  });

  const save = useMutation({
    mutationFn: (values: Record<string, unknown>) => {
      if (editing) {
        const { code: _code, ...patch } = values;
        return api<VideoChannel>(`/api/video-gauge/channels/${editing.id}`, { method: 'PATCH', body: jsonBody(patch) });
      }
      return api<VideoChannel>('/api/video-gauge/channels', {
        method: 'POST',
        body: jsonBody({ site_id: siteId, presets: [], ...values }),
      });
    },
    onSuccess: async () => {
      message.success(editing ? '视频通道已更新' : '视频通道已登记');
      setFormOpen(false);
      setEditing(null);
      form.resetFields();
      await qc.invalidateQueries({ queryKey: ['video-channels', siteId] });
      await qc.invalidateQueries({ queryKey: ['video-gauge-channels', siteId] });
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '保存失败'),
  });

  function openCreate() {
    setEditing(null);
    form.setFieldsValue({ source_type: 'gb28181', status: 'not_configured', ptz_supported: false, preview_video_path: '', note: '' });
    setFormOpen(true);
  }
  function openEdit(row: VideoChannel) {
    setEditing(row);
    form.setFieldsValue({
      code: row.code, name: row.name, station_id: row.station_id ?? undefined,
      source_type: row.source_type, status: row.status, channel_ref: row.channel_ref,
      vendor: row.vendor, model: row.model, ptz_supported: row.ptz_supported,
      preview_video_path: row.preview_video_path, note: row.note,
    });
    setFormOpen(true);
  }

  const stationOptions = (stations.data || []).map((station) => ({ value: station.id, label: `${station.name}（${station.code}）` }));

  return (
    <div className={embedded ? undefined : 'page-wrap'}>
      {embedded ? (
        <Space wrap style={{ marginBottom: 12 }}>
          <Typography.Text type="secondary">摄像机通道清单、测站绑定与云台能力；实时调阅需 GB28181/WVP 或 ONVIF 接入。</Typography.Text>
          <Tag color={platform.data?.configured ? 'success' : 'warning'}>{platform.data?.configured ? '视频平台已配置' : '视频平台未配置'}</Tag>
          {canEdit && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>新增通道</Button>}
        </Space>
      ) : (
        <PageHeader
          title="视频通道"
          description="摄像机通道清单、测站绑定与云台能力；实时调阅需 GB28181/WVP 或 ONVIF 接入。"
          extra={<Space wrap>
            <Tag color={platform.data?.configured ? 'success' : 'warning'}>{platform.data?.configured ? '视频平台已配置' : '视频平台未配置'}</Tag>
            <Button onClick={() => navigate('/video-gauge')}>视频水尺</Button>
            {canEdit && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>新增通道</Button>}
          </Space>}
        />
      )}
      {channels.isError ? <Alert type="error" showIcon message="视频通道加载失败" /> : (
        <Card size="small" title={`通道 ${channels.data?.length || 0} 个`}>
          <Table
            rowKey="id"
            size="small"
            loading={channels.isLoading}
            dataSource={channels.data || []}
            pagination={false}
            scroll={{ x: 940 }}
            columns={[
              { title: '通道', dataIndex: 'name', width: 200, render: (value, row) => <Space direction="vertical" size={0}><span>{value}</span><Typography.Text type="secondary">{row.code}</Typography.Text></Space> },
              { title: '绑定测站', dataIndex: 'station_id', width: 160, render: (value) => stations.data?.find((station) => station.id === value)?.name || '未绑定' },
              { title: '来源', dataIndex: 'source_type', width: 110, render: (value) => SOURCE_TYPE[value] || value },
              { title: '状态', dataIndex: 'status', width: 100, render: (value) => <Tag color={CHANNEL_STATUS[value]?.color}>{CHANNEL_STATUS[value]?.text || value}</Tag> },
              { title: '云台 / 预置位', width: 140, render: (_v, row) => row.ptz_supported ? `支持 · ${row.presets.length} 个预置位` : '不支持' },
              { title: '最近画面', dataIndex: 'last_frame_at', width: 150, render: (value) => value ? formatBusinessTime(value) : '无' },
              {
                title: '操作', key: 'actions', width: 190, render: (_v, row) => (
                  <Space size={4}>
                    <Button type="link" size="small" onClick={() => setPreview(row)}>调阅</Button>
                    {canEdit && <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>编辑</Button>}
                    {canEdit && (
                      <Button
                        type="link"
                        size="small"
                        danger={row.status !== 'frozen'}
                        onClick={() => {
                          const freezing = row.status !== 'frozen';
                          Modal.confirm({
                            title: freezing ? `冻结通道「${row.name}」？` : `解冻通道「${row.name}」？`,
                            content: freezing
                              ? '冻结后该通道暂停参与视频水尺取帧与调阅，通道台账保留；需要时随时解冻。'
                              : '解冻后通道恢复此前的接入状态。',
                            okText: freezing ? '确认冻结' : '确认解冻',
                            cancelText: '取消',
                            onOk: async () => {
                              try {
                                await api<VideoChannel>(`/api/video-gauge/channels/${row.id}`, { method: 'PATCH', body: jsonBody({ status: freezing ? 'frozen' : 'offline' }) });
                                message.success(freezing ? '通道已冻结' : '通道已解冻');
                                await qc.invalidateQueries({ queryKey: ['video-channels', siteId] });
                              } catch (error) {
                                message.error(error instanceof Error ? error.message : '操作失败');
                              }
                            },
                          });
                        }}
                      >
                        {row.status === 'frozen' ? '解冻' : '冻结'}
                      </Button>
                    )}
                  </Space>
                ),
              },
            ]}
            locale={{ emptyText: <Empty description="尚未登记视频通道" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
          />
        </Card>
      )}

      <Modal
        title={preview ? `视频调阅 · ${preview.name}` : '视频调阅'}
        open={Boolean(preview)}
        onCancel={() => setPreview(null)}
        footer={null}
        width={860}
        destroyOnClose
      >
        {preview?.preview_video_path ? (
          <video src={preview.preview_video_path} controls autoPlay loop muted playsInline style={{ width: '100%', borderRadius: 8, background: '#0e2733' }} />
        ) : (
          <Alert
            type="info"
            showIcon
            message="实时视频未接入"
            description={`通道 ${preview?.channel_ref || '未填写编号'}；${platform.data?.note || '需配置 GB28181/WVP 或 ONVIF 后才能调阅实时画面。'}`}
          />
        )}
        {preview?.note && <Typography.Paragraph type="secondary" className="vg-note">{preview.note}</Typography.Paragraph>}
      </Modal>

      <Modal
        title={editing ? `编辑视频通道 · ${editing.name}` : '新增视频通道'}
        open={formOpen}
        onCancel={() => { setFormOpen(false); setEditing(null); }}
        onOk={() => void form.submit()}
        okText="保存"
        confirmLoading={save.isPending}
        width={720}
        destroyOnClose
      >
        <Form name="video-channel" form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="code" label="通道编码" rules={[{ required: true }]}><Input disabled={Boolean(editing)} /></Form.Item></Col>
            <Col span={12}><Form.Item name="name" label="通道名称" rules={[{ required: true }]}><Input /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="station_id" label="绑定测站"><Select allowClear showSearch optionFilterProp="label" options={stationOptions} placeholder="选择测站" /></Form.Item></Col>
            <Col span={12}><Form.Item name="source_type" label="接入方式"><Select options={Object.entries(SOURCE_TYPE).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="status" label="通道状态"><Select options={Object.entries(CHANNEL_STATUS).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
            <Col span={12}><Form.Item name="channel_ref" label="通道编号"><Input placeholder="设备国标编号/通道编号" /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="vendor" label="厂商"><Input /></Form.Item></Col>
            <Col span={12}><Form.Item name="model" label="型号"><Input /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="ptz_supported" label="支持云台" valuePropName="checked"><Switch /></Form.Item></Col>
            <Col span={12}><Form.Item name="preview_video_path" label="离线预览视频"><Input placeholder="/video-gauge/demo-camera.mp4" /></Form.Item></Col>
          </Row>
          <Form.Item name="note" label="说明"><Input.TextArea rows={2} /></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
