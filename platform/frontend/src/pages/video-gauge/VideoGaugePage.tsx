import { CameraOutlined, CloudUploadOutlined, ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Descriptions, Empty, Form, Image, Input, InputNumber, List, Modal, Radio, Row, Select, Space, Statistic, Table, Tabs, Tag, Typography, Upload, message } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';
import { formatBusinessTime } from '../../utils/display';
import './video-gauge-visual.css';

type GaugeReading = {
  id: number;
  station_id: number;
  captured_at: string;
  level_m: number | null;
  status: string;
  source: string;
  method: string;
  elapsed_ms: number | null;
  anchors_count: number;
  residual_m: number | null;
  waterline_y: number | null;
  reason: string;
  image_path: string;
  annotated_path: string;
  review_status: string;
  review_value_m: number | null;
  review_note: string;
  reviewed_by: string;
  reviewed_at: string | null;
  measurement_id: number | null;
};

type GaugeReviewHistory = {
  reviewer: string;
  reviewed_at: string | null;
  decision: string;
  value_m: number | null;
  note: string;
};

type GaugePoint = {
  station_id: number;
  station_name: string;
  station_code: string;
  channel_id: number | null;
  channel_name: string;
  channel_status: string;
  source_type: string;
  calibration_id: number | null;
  calibration_status: string;
  gauge_type: string;
  base_value_m: number | null;
  comparable: boolean;
  latest: GaugeReading | null;
  readings_24h: number;
  failed_24h: number;
  pending_reviews: number;
};

type VideoChannel = {
  id: number;
  site_id: number;
  station_id: number | null;
  code: string;
  name: string;
  source_type: string;
  channel_ref: string;
  vendor: string;
  model: string;
  ptz_supported: boolean;
  presets: Array<Record<string, unknown>>;
  status: string;
  last_frame_at: string | null;
  last_error: string;
  preview_video_path: string;
  note: string;
};

type GaugeCalibration = {
  id: number;
  site_id: number;
  station_id: number;
  channel_id: number;
  gauge_type: string;
  unit: string;
  base_value_m: number | null;
  correction_m: number;
  sensitivity: number | null;
  roi: number[];
  scene_name: string;
  preset_index: number | null;
  status: string;
  calibrated_at: string | null;
  calibrated_by: string;
  note: string;
  updated_at: string;
};

type Diagnostic = {
  level: 'error' | 'warn' | 'info';
  code: string;
  title: string;
  detail: string;
  station_id: number | null;
  reading_id: number | null;
};

type PointDetail = {
  point: GaugePoint;
  channel: VideoChannel | null;
  calibration: GaugeCalibration | null;
  calibrations: GaugeCalibration[];
  readings: GaugeReading[];
  compare: {
    reference_value: number | null;
    reference_unit: string;
    reference_ts: string;
    video_value: number | null;
    video_converted: number | null;
    comparable: boolean;
    time_aligned: boolean;
    deviation: number | null;
    note: string;
  } | null;
  diagnostics: Diagnostic[];
};

const CHANNEL_STATUS: Record<string, { text: string; color: string }> = {
  not_configured: { text: '未接入', color: 'default' },
  online: { text: '在线', color: 'success' },
  offline: { text: '离线', color: 'error' },
  frozen: { text: '画面冻结', color: 'warning' },
};

const SOURCE_TYPE: Record<string, string> = {
  gb28181: 'GB28181',
  onvif: 'ONVIF',
  rtsp: 'RTSP',
  sample: '离线样图',
  not_configured: '未配置',
};

const READING_STATUS: Record<string, { text: string; color: string }> = {
  estimated: { text: '已出数', color: 'processing' },
  unreadable: { text: '未出数', color: 'error' },
  failed: { text: '识别失败', color: 'error' },
};

const REVIEW_STATUS: Record<string, { text: string; color: string }> = {
  pending: { text: '待复核', color: 'gold' },
  confirmed: { text: '已确认', color: 'success' },
  corrected: { text: '已修正', color: 'blue' },
  rejected: { text: '已驳回', color: 'default' },
  not_required: { text: '无需复核', color: 'default' },
};

const CALIBRATION_STATUS: Record<string, { text: string; color: string }> = {
  sample: { text: '离线样例', color: 'orange' },
  uncalibrated: { text: '未标定', color: 'default' },
  configured: { text: '已配置', color: 'blue' },
  validated: { text: '现场比测通过', color: 'success' },
};

const GAUGE_TYPE: Record<string, string> = {
  decimal_e: '小数 E 形尺',
  short: '短水尺',
  long: '长水尺',
  segmented: '分段水尺',
  concrete: '水泥水尺',
  oblique: '斜式水尺',
  block: '方块水尺',
  virtual: '虚拟水尺',
};

const SOURCE_LABEL: Record<string, { text: string; color: string }> = {
  sample: { text: '离线样例', color: 'orange' },
  simulated: { text: '模拟演示', color: 'purple' },
  algorithm: { text: '算法识别', color: 'blue' },
  manual: { text: '人工录入', color: 'green' },
  ingested: { text: '外部接入', color: 'default' },
};

const DIAGNOSTIC_COLOR: Record<string, string> = { error: 'red', warn: 'orange', info: 'blue' };

const SAMPLE_CATALOG = [
  { value: 'camera', label: '摄像头样图（小数 E 形尺）', stationCode: 'QS-WL-UP' },
  { value: 'pillars', label: '多柱样图（整数刻度，应拒绝读数）', stationCode: 'QS-WL-DOWN' },
];

type GroupedDiagnostic = {
  code: string;
  level: Diagnostic['level'];
  label: string;
  detail: string;
  stations: string[];
  station_id: number | null;
};

const LEVEL_ORDER: Record<Diagnostic['level'], number> = { error: 0, warn: 1, info: 2 };

function groupDiagnostics(items: Diagnostic[]): GroupedDiagnostic[] {
  const grouped = new Map<string, GroupedDiagnostic>();
  for (const item of items) {
    const [first, ...rest] = item.title.split('：');
    const stationName = rest.length ? first : '全站';
    const label = rest.length ? rest.join('：') : item.title;
    const existing = grouped.get(item.code);
    if (existing) {
      if (!existing.stations.includes(stationName)) existing.stations.push(stationName);
    } else {
      grouped.set(item.code, {
        code: item.code,
        level: item.level,
        label,
        detail: item.detail,
        stations: [stationName],
        station_id: item.station_id,
      });
    }
  }
  return [...grouped.values()].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || b.stations.length - a.stations.length);
}

function levelText(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '未出数';
}

function pointState(point: GaugePoint): { text: string; color: string } {
  if (!point.latest) return { text: '无记录', color: 'default' };
  if (point.latest.status !== 'estimated') return { text: '识别异常', color: 'error' };
  if (point.latest.review_status === 'pending') return { text: '待复核', color: 'gold' };
  if (point.channel_status !== 'online' || !point.comparable) return { text: '待完善', color: 'blue' };
  return { text: '正常', color: 'success' };
}

// 概览只使用已有识别记录的本地静态图片，绝不把视频流当缩略图加载。
function readingImage(path: string | undefined): string {
  return path && /^\/(?:uploads\/video-gauge\/|video-gauge\/)[^?#]+\.(?:jpe?g|png|webp)$/i.test(path) ? path : '';
}

function ReadingThumbnail({ reading }: { reading: GaugeReading | null }) {
  const annotated = readingImage(reading?.annotated_path);
  const original = readingImage(reading?.image_path);
  const [failed, setFailed] = useState<string[]>([]);
  const src = [annotated, original].find((path) => path && !failed.includes(path));
  return (
    <div className="vg-overview-frame">
      {src ? <img src={src} loading="lazy" decoding="async" alt={src === annotated ? '最近一次识别标注图' : '最近一次识别原图'} onError={() => setFailed((paths) => [...paths, src])} />
        : <span className="vg-overview-empty">{annotated || original ? '最近图片不可用' : '暂无识别图片'}<small>{reading ? '诊断与读数见下方' : '尚无识别记录'}</small></span>}
      {src && <span className="vg-overview-image-kind">{src === annotated ? '识别标注' : '识别原图'} · 非直播</span>}
    </div>
  );
}

export function VideoGaugePage() {
  const { siteId } = useSite();
  const { user } = useAuth();
  const qc = useQueryClient();
  const canReview = user?.role === 'admin' || user?.role === 'manager';
  const canRecognize = user?.role !== 'viewer';
  const [searchParams] = useSearchParams();
  const stationParam = Number(searchParams.get('station'));
  const [selected, setSelected] = useState<number | null>(Number.isFinite(stationParam) && stationParam > 0 ? stationParam : null);
  const [activeTab, setActiveTab] = useState('points');
  const [imageMode, setImageMode] = useState<'video' | 'annotated' | 'original'>('video');
  const [recognizeOpen, setRecognizeOpen] = useState(false);
  const [reviewing, setReviewing] = useState<GaugeReading | null>(null);
  const [historyReading, setHistoryReading] = useState<GaugeReading | null>(null);
  const [recognizeForm] = Form.useForm();
  const [reviewForm] = Form.useForm();
  const [calibrationForm] = Form.useForm();
  const [calibrationOpen, setCalibrationOpen] = useState(false);
  const [calibrationCreateForm] = Form.useForm();

  const points = useQuery({
    queryKey: ['video-gauge-points', siteId],
    queryFn: () => api<GaugePoint[]>(`/api/video-gauge/points?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const channels = useQuery({
    queryKey: ['video-gauge-channels', siteId],
    queryFn: () => api<VideoChannel[]>(`/api/video-gauge/channels?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });
  const diagnostics = useQuery({
    queryKey: ['video-gauge-diagnostics', siteId],
    queryFn: () => api<Diagnostic[]>(`/api/video-gauge/diagnostics?site_id=${siteId}`),
    enabled: Boolean(siteId),
  });

  const activeId = selected ?? points.data?.[0]?.station_id ?? null;
  const detail = useQuery({
    queryKey: ['video-gauge-detail', siteId, activeId],
    queryFn: () => api<PointDetail>(`/api/video-gauge/points/${activeId}?site_id=${siteId}`),
    enabled: Boolean(siteId && activeId),
  });
  const reviews = useQuery({
    queryKey: ['gauge-reviews', historyReading?.id],
    queryFn: () => api<GaugeReviewHistory[]>(`/api/video-gauge/readings/${historyReading!.id}/reviews`),
    enabled: Boolean(historyReading),
  });

  const lastSite = useRef(siteId);
  useEffect(() => {
    if (lastSite.current === siteId) return;
    lastSite.current = siteId;
    setSelected(null);
    setImageMode('video');
    // 切站时清掉上一库的复核/历史弹窗，避免把旧站点读数带到新站点
    setReviewing(null);
    setHistoryReading(null);
    setCalibrationOpen(false);
  }, [siteId]);
  useEffect(() => {
    if (selected != null && points.data && !points.data.some((item) => item.station_id === selected)) {
      setSelected(null);
    }
  }, [points.data, selected]);

  async function refresh() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['video-gauge-points', siteId] }),
      qc.invalidateQueries({ queryKey: ['video-gauge-detail', siteId, activeId] }),
      qc.invalidateQueries({ queryKey: ['video-gauge-diagnostics', siteId] }),
      qc.invalidateQueries({ queryKey: ['video-gauge-channels', siteId] }),
    ]);
  }

  const recognize = useMutation({
    mutationFn: (values: { sample_id: string }) =>
      api<GaugeReading>('/api/video-gauge/recognize/sample', {
        method: 'POST',
        body: jsonBody({ site_id: siteId, station_id: activeId, threshold: 0.5, ...values }),
      }),
    onSuccess: async (row) => {
      message.success(row.status === 'estimated' ? `识别完成：${levelText(row.level_m)} m` : `识别完成：${READING_STATUS[row.status]?.text || row.status}`);
      setRecognizeOpen(false);
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '识别失败'),
  });

  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append('site_id', String(siteId));
      body.append('station_id', String(activeId));
      body.append('threshold', '0.5');
      body.append('file', file);
      return api<GaugeReading>('/api/video-gauge/recognize/upload', { method: 'POST', body });
    },
    onSuccess: async (row) => {
      message.success(row.status === 'estimated' ? `识别完成：${levelText(row.level_m)} m` : `识别完成：${READING_STATUS[row.status]?.text || row.status}`);
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '上传识别失败'),
  });

  const review = useMutation({
    mutationFn: ({ id, values }: { id: number; values: { decision: string; value_m?: number | null; note?: string } }) =>
      api<GaugeReading>(`/api/video-gauge/readings/${id}/review`, {
        method: 'POST',
        body: jsonBody({ ...values, value_m: values.decision === 'corrected' ? values.value_m ?? null : null }),
      }),
    onSuccess: async () => {
      message.success('复核已留痕');
      setReviewing(null);
      reviewForm.resetFields();
      await refresh();
      await qc.invalidateQueries({ queryKey: ['gauge-reviews'] });
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '复核失败'),
  });

  const createCalibration = useMutation({
    mutationFn: (values: Record<string, unknown>) =>
      api<GaugeCalibration>('/api/video-gauge/calibrations', { method: 'POST', body: jsonBody({ site_id: siteId, ...values }) }),
    onSuccess: async () => {
      message.success('标定已创建');
      setCalibrationOpen(false);
      calibrationCreateForm.resetFields();
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '创建失败'),
  });

  const saveCalibration = useMutation({
    mutationFn: ({ id, values }: { id: number; values: Record<string, unknown> }) =>
      api<GaugeCalibration>(`/api/video-gauge/calibrations/${id}`, { method: 'PUT', body: jsonBody(values) }),
    onSuccess: async () => {
      message.success('标定参数已保存');
      await refresh();
    },
    onError: (error) => message.error(error instanceof Error ? error.message : '保存失败'),
  });

  const point = detail.data?.point;
  const calibration = detail.data?.calibration;
  const sampleOptions = SAMPLE_CATALOG.filter((option) => option.stationCode === point?.station_code);
  const latest = point?.latest;
  const readings = detail.data?.readings || [];
  const pointDiagnostics = detail.data?.diagnostics || [];
  const allDiagnostics = diagnostics.data || [];
  const groupedDiagnostics = groupDiagnostics(allDiagnostics);
  const totalReadings = (points.data || []).reduce((sum, item) => sum + item.readings_24h, 0);
  const failedReadings = (points.data || []).reduce((sum, item) => sum + item.failed_24h, 0);
  const pendingReviews = (points.data || []).reduce((sum, item) => sum + item.pending_reviews, 0);
  const onlineChannels = (channels.data || []).filter((item) => item.status === 'online').length;
  const problemItems = allDiagnostics.filter((item) => item.level === 'error');

  function openReview(row: GaugeReading) {
    setReviewing(row);
    reviewForm.setFieldsValue({ decision: 'confirmed', value_m: row.level_m ?? undefined, note: '' });
  }

  const previewVideo = detail.data?.channel?.preview_video_path || '';
  const hasPreviewVideo = Boolean(previewVideo);
  const mode = imageMode === 'video' && !hasPreviewVideo ? 'annotated' : imageMode;
  const snapshot = latest ? (mode === 'annotated' ? latest.annotated_path : latest.image_path) : '';

  return (
    <div className="page-wrap vg-page">
      <PageHeader
        title="视频识别复核"
        description="视频是水位采集手段；这里管理点位、标定、识别记录与人工复核，确认后写入监测主链"
        extra={
          <Space wrap>
            <span>实时播放器未接入 · 在线通道 {onlineChannels}</span>
            <Button
              icon={<CameraOutlined />}
              title={sampleOptions.length ? undefined : '该点位没有离线样图，请上传现场照片'}
              onClick={() => { recognizeForm.setFieldsValue({ sample_id: sampleOptions[0]?.value }); setRecognizeOpen(true); }}
              disabled={!canRecognize || !activeId || sampleOptions.length === 0}
            >识别样图</Button>
            <Upload accept="image/*" showUploadList={false} beforeUpload={(file) => { void upload.mutate(file); return false; }}>
              <Button icon={<CloudUploadOutlined />} loading={upload.isPending} disabled={!canRecognize || !activeId}>上传识别</Button>
            </Upload>
          </Space>
        }
      />

      <Row gutter={[12, 12]} className="section-row">
        <Col xl={4} md={8} xs={12}><Card size="small"><Statistic title="水尺点位" value={points.data?.length || 0} /></Card></Col>
        <Col xl={4} md={8} xs={12}><Card size="small"><Statistic title="在线视频通道" value={`${onlineChannels}/${channels.data?.length || 0}`} /></Card></Col>
        <Col xl={4} md={8} xs={12}><Card size="small"><Statistic title="24h 识别" value={totalReadings} suffix="条" /></Card></Col>
        <Col xl={4} md={8} xs={12}><Card size="small"><Statistic title="24h 未出数" value={failedReadings} suffix="条" valueStyle={failedReadings ? { color: '#cf1322' } : undefined} /></Card></Col>
        <Col xl={4} md={8} xs={12}><Card size="small"><Statistic title="待复核" value={pendingReviews} /></Card></Col>
        <Col xl={4} md={8} xs={12}><Card size="small"><Statistic title="异常" value={problemItems.length} /></Card></Col>
      </Row>

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        style={{ marginTop: 16 }}
        items={[
          {
            key: 'points',
            label: '点位值守',
            children: (
              <>
                <Card title="水尺点位 · 最近识别概览" size="small" loading={points.isLoading}>
                    <p className="vg-overview-note">并列展示最近一次识别的静态图片与诊断；采集时间各自独立，尺面读数不等于同基准水位。</p>
                    {diagnostics.isError ? <Alert type="error" showIcon message="全站诊断读取失败，请刷新重试；下方保留点位记录。" /> : (
                      groupedDiagnostics.length > 0 && <div className="vg-overview-diagnostics" aria-label="全站诊断摘要">
                        {groupedDiagnostics.slice(0, 3).map((item) => <span key={item.code}><Tag color={DIAGNOSTIC_COLOR[item.level]}>{item.label}</Tag>{item.stations.join('、')}</span>)}
                        <Button type="link" size="small" onClick={() => setActiveTab('diagnostics')}>查看全部 {allDiagnostics.length} 项诊断</Button>
                      </div>
                    )}
                    {points.isError ? <Alert type="error" showIcon message="点位加载失败" /> : !points.data?.length ? (
                      <Empty description="尚未登记视频水尺点位" image={Empty.PRESENTED_IMAGE_SIMPLE} />
                    ) : (
                      <div className="vg-point-grid">
                        {points.data.map((item) => {
                          const state = pointState(item);
                          const issues = allDiagnostics.filter((diagnostic) => diagnostic.station_id === item.station_id && diagnostic.level !== 'info').sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
                          const boundary = item.latest?.source === 'sample' ? '离线样例 · 非现场' : item.latest?.source === 'simulated' ? '模拟演示 · 非现场' : item.latest ? (SOURCE_LABEL[item.latest.source]?.text || item.latest.source) : '尚无记录';
                          return (
                            <button key={item.station_id} type="button" aria-pressed={item.station_id === activeId} className={`vg-point${item.station_id === activeId ? ' is-active' : ''}`} onClick={() => { setSelected(item.station_id); setImageMode('annotated'); }}>
                              <div className="vg-point-head">
                                <span className="vg-point-name">{item.station_name}</span>
                                <Tag color={state.color}>{state.text}</Tag>
                              </div>
                              <div className="vg-point-meta" title={`${item.station_code} · ${item.channel_name || '未登记通道'}`}>{item.station_code} · {item.channel_name || '未登记通道'}</div>
                              <ReadingThumbnail key={`${siteId}-${item.latest?.id ?? 'empty'}`} reading={item.latest} />
                              <div className="vg-overview-boundary">{boundary}</div>
                              <div className={`vg-point-value${item.latest?.level_m == null ? ' is-empty' : ''}`}>
                                {item.latest?.level_m != null ? <>{levelText(item.latest.level_m)}<small>m 尺面</small></> : item.latest ? '未出数' : '—'}
                              </div>
                              <div className="vg-overview-time">{item.latest ? formatBusinessTime(item.latest.captured_at) : '无采集时间'}</div>
                              <div className="vg-point-tags">
                                <Tag color={CHANNEL_STATUS[item.channel_status]?.color}>{CHANNEL_STATUS[item.channel_status]?.text || item.channel_status}</Tag>
                                {!item.comparable && <Tag color="gold">{item.calibration_status === 'configured' ? '未现场比测' : '基准未标定'}</Tag>}
                              </div>
                              <div className="vg-overview-counts">24h 未出数 {item.failed_24h}/{item.readings_24h} · 待复核 {item.pending_reviews}</div>
                              <div className={`vg-overview-issue${issues[0]?.level === 'error' ? ' is-error' : ''}`}>
                                {issues[0] ? `${issues[0].title.replace(`${item.station_name}：`, '')}${issues.length > 1 ? ` · 另 ${issues.length - 1} 项` : ''}` : item.latest?.reason || (diagnostics.isError ? '诊断读取失败' : diagnostics.isLoading ? '诊断加载中' : '暂无诊断异常')}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </Card>
                <div className="section-row">
                  {!activeId ? <Card><Empty description="先登记一个水尺点位" /></Card> : detail.isError ? <Alert type="error" showIcon message="点位详情加载失败" /> : (
                    <Card
                      loading={detail.isLoading}
                      title={<Space wrap><span>{point?.station_name || '水尺点位'}</span>{point?.latest?.source && SOURCE_LABEL[point.latest.source] && <Tag color={SOURCE_LABEL[point.latest.source].color}>{SOURCE_LABEL[point.latest.source].text}</Tag>}{point && !point.comparable && <Tag color="gold">基值未标定</Tag>}</Space>}
                      extra={<Space wrap><Radio.Group size="small" value={mode} onChange={(event) => setImageMode(event.target.value)} options={[...(hasPreviewVideo ? [{ label: '演示视频', value: 'video' }] : []), { label: '标注图', value: 'annotated' }, { label: '原图', value: 'original' }]} /><Button size="small" icon={<ReloadOutlined />} onClick={() => void detail.refetch()}>刷新</Button></Space>}
                    >
                      <Row gutter={[16, 16]}>
                        <Col xl={13} span={24}>
                          <div className="vg-snapshot">
                            {mode === 'video' && hasPreviewVideo ? (
                              <video className="vg-snapshot-video" src={previewVideo} controls autoPlay muted loop playsInline />
                            ) : snapshot ? (
                              <Image src={snapshot} alt="水尺识别画面" className="vg-snapshot-image" />
                            ) : <Empty description="暂无识别画面" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
                          </div>
                          <Typography.Paragraph type="secondary" className="vg-note">
                            {mode === 'video' && hasPreviewVideo
                              ? '演示视频由样图多帧合成，用于展示识别过程；不是现场直播，不代表实时水位。'
                              : latest?.source === 'sample'
                                ? '仓库内离线样图，不是现场实时抓拍；样图水印为曹家河水位站 2021-05-07，与当前水库无关。'
                                : latest?.source === 'simulated'
                                  ? '模拟演示图，由脚本生成并由真实算法识别，不是现场照片。'
                                  : latest ? '上传图片的识别画面。' : '尚未运行识别。'}
                          </Typography.Paragraph>
                        </Col>
                        <Col xl={11} span={24}>
                          <div className="vg-reading">
                            <div className="vg-reading-label">尺面读数</div>
                            <div className={`vg-reading-value${latest?.level_m == null ? ' is-empty' : ''}`}>
                              {latest?.level_m != null ? <>{levelText(latest.level_m)}<span>m</span></> : latest ? '未出数' : '无记录'}
                            </div>
                            <Space wrap size={6}>
                              {latest && <Tag color={READING_STATUS[latest.status]?.color}>{READING_STATUS[latest.status]?.text || latest.status}</Tag>}
                              {latest && <Tag color={REVIEW_STATUS[latest.review_status]?.color}>{REVIEW_STATUS[latest.review_status]?.text || latest.review_status}</Tag>}
                              {latest?.measurement_id && <Tag color="cyan">已入监测</Tag>}
                            </Space>
                            <div className="vg-reading-meta">
                              <span>识别时间 <b>{latest ? formatBusinessTime(latest.captured_at) : '暂无'}</b></span>
                              <span>耗时 <b>{latest?.elapsed_ms ? `${(latest.elapsed_ms / 1000).toFixed(2)} s` : '—'}</b></span>
                              <span>刻度锚点 <b>{latest ? `${latest.anchors_count} 个` : '—'}</b></span>
                              <span>拟合残差 <b>{latest?.residual_m != null ? `${(latest.residual_m * 1000).toFixed(1)} mm` : '—'}</b></span>
                            </div>
                            {latest && latest.status === 'estimated' && (
                              latest.measurement_id
                                ? <Typography.Paragraph type="secondary" className="vg-note" style={{ marginTop: 8 }}>已写入监测主链；质量按标定状态标记，可疑质量不会进入过程线。</Typography.Paragraph>
                                : <Typography.Paragraph type="secondary" className="vg-note" style={{ marginTop: 8 }}>{point?.comparable ? '待人工复核后写入监测主链。' : '水尺未标定，暂不写入监测主链。'}</Typography.Paragraph>
                            )}
                            {latest && latest.review_status === 'corrected' && (
                              <Alert type="success" showIcon message={`人工复核读数 ${levelText(latest.review_value_m)} m`} description={latest.review_note || `复核人：${latest.reviewed_by}`} />
                            )}
                            {latest && latest.status !== 'estimated' && (
                              <Alert type="error" showIcon message="本次未出数，不生成读数" description={latest.reason || '算法未能给出稳定水线。'} />
                            )}
                            {canReview && latest && latest.review_status === 'pending' && (
                              <Button type="primary" block className="section-row" onClick={() => openReview(latest)}>复核这条读数</Button>
                            )}
                          </div>
                        </Col>
                      </Row>
                      <Row gutter={[16, 16]} className="section-row">
                        <Col xl={12} span={24}>
                          <Card size="small" title="与本站水位对比">
                            {detail.data?.compare ? (
                              detail.data.compare.video_converted == null && !detail.data.compare.comparable ? (
                                <Alert
                                  type="info"
                                  showIcon
                                  message={point?.calibration_status === 'configured' ? '已填基值但未现场比测，暂不与雷达/人工水位比较' : '水尺未标定，暂不与雷达/人工水位比较'}
                                  description={point?.calibration_status === 'configured' ? '现场比测通过后才会把尺面读数换算成同基准水位并计算偏差。' : '填写水位基值并完成现场比测后再比较。'}
                                />
                              ) : (
                              <Descriptions column={1} size="small">
                                <Descriptions.Item label="雷达/人工参考值">{levelText(detail.data.compare.reference_value)} {detail.data.compare.reference_unit}<Typography.Text type="secondary">（{formatBusinessTime(detail.data.compare.reference_ts)}）</Typography.Text></Descriptions.Item>
                                <Descriptions.Item label="视频读数">{levelText(detail.data.compare.video_value)} m{detail.data.compare.video_converted != null ? `（换算 ${levelText(detail.data.compare.video_converted)} m）` : ''}</Descriptions.Item>
                                <Descriptions.Item label="时间同步"><Tag color={detail.data.compare.time_aligned ? 'success' : 'gold'}>{detail.data.compare.time_aligned ? '同一时段' : '时间不同步'}</Tag></Descriptions.Item>
                                <Descriptions.Item label="偏差">{detail.data.compare.deviation != null ? `${detail.data.compare.deviation.toFixed(3)} m` : '—'}</Descriptions.Item>
                                <Descriptions.Item label="可比性"><Tag color={detail.data.compare.comparable ? 'success' : 'gold'}>{detail.data.compare.comparable ? '同基准可比' : detail.data.compare.video_converted == null ? (point?.calibration_status === 'configured' ? '未现场比测' : '基准未标定') : '仅参考'}</Tag></Descriptions.Item>
                              </Descriptions>
                              )
                            ) : <Empty description={point?.comparable ? '本站暂无雷达/人工水位观测' : '暂无本站水位可比数据'} image={Empty.PRESENTED_IMAGE_SIMPLE} />}
                            {!(detail.data?.compare && detail.data.compare.video_converted == null && !detail.data.compare.comparable) && (
                              <Typography.Paragraph type="secondary" className="vg-note">{detail.data?.compare?.note || (point?.comparable ? '水尺已标定，但本站没有可比的雷达/人工水位观测。' : '填写水位基值与修正值并完成现场比测后，才能与雷达/人工水位同基准比较。')}</Typography.Paragraph>
                            )}
                          </Card>
                        </Col>
                        <Col xl={12} span={24}>
                          <Card size="small" title="点位诊断" extra={<Button type="link" size="small" onClick={() => setActiveTab('diagnostics')}>全部异常</Button>}>
                            {pointDiagnostics.length ? (
                              <List size="small" dataSource={pointDiagnostics.slice(0, 3)} renderItem={(item) => (
                                <List.Item>
                                  <Space align="start">
                                    <Tag color={DIAGNOSTIC_COLOR[item.level]}>{item.level === 'error' ? '异常' : item.level === 'warn' ? '注意' : '说明'}</Tag>
                                    <div><Typography.Text strong>{item.title}</Typography.Text><div className="vg-note">{item.detail}</div></div>
                                  </Space>
                                </List.Item>
                              )} />
                            ) : <Empty description="当前没有诊断项" image={Empty.PRESENTED_IMAGE_SIMPLE} />}
                          </Card>
                        </Col>
                      </Row>
                      <Card size="small" title={`识别记录 ${readings.length} 条`} className="section-row">
                        <Table
                          rowKey="id"
                          size="small"
                          scroll={{ x: 900 }}
                          dataSource={readings}
                          pagination={{ pageSize: 6, hideOnSinglePage: true }}
                          columns={[
                            { title: '识别时间', dataIndex: 'captured_at', width: 150, render: (value) => formatBusinessTime(value) },
                            { title: '读数', dataIndex: 'level_m', width: 136, render: (value, row) => (
                              <Space size={4}><span>{value == null ? '未出数' : `${levelText(value)} m`}</span>{row.source === 'sample' && <Tag color="orange">样例</Tag>}</Space>
                            ) },
                            { title: '状态', dataIndex: 'status', width: 90, render: (value) => <Tag color={READING_STATUS[value]?.color}>{READING_STATUS[value]?.text || value}</Tag> },
                            { title: '锚点 / 残差', width: 116, render: (_: unknown, row: GaugeReading) => `${row.anchors_count} / ${row.residual_m != null ? `${(row.residual_m * 1000).toFixed(1)}mm` : '—'}` },
                            { title: '耗时', dataIndex: 'elapsed_ms', width: 80, render: (value) => (value ? `${(value / 1000).toFixed(2)}s` : '—') },
                            { title: '复核', dataIndex: 'review_status', width: 110, render: (value, row) => (
                              <Space size={4}><Tag color={REVIEW_STATUS[value]?.color}>{REVIEW_STATUS[value]?.text || value}</Tag>{row.review_value_m != null && <span>{levelText(row.review_value_m)} m</span>}</Space>
                            ) },
                            { title: '监测', key: 'measurement', width: 94, render: (_: unknown, row: GaugeReading) => row.measurement_id ? <Tag color="cyan">已写入</Tag> : row.status === 'estimated' ? <Typography.Text type="secondary">{point?.comparable ? '待复核' : '未标定'}</Typography.Text> : <Typography.Text type="secondary">—</Typography.Text> },
                            {
                              title: '操作', key: 'actions', width: 144, render: (_: unknown, row: GaugeReading) => (
                                <Space size={4}>
                                  {canReview && row.status === 'estimated' && <Button type="link" size="small" onClick={() => openReview(row)}>{row.review_status === 'pending' ? '复核' : '改判'}</Button>}
                                  <Button type="link" size="small" onClick={() => setHistoryReading(row)}>历史</Button>
                                </Space>
                              ),
                            },
                          ]}
                        />
                      </Card>
                    </Card>
                  )}
                </div>
              </>
            ),
          },
          {
            key: 'devices',
            label: '设备与标定',
            children: (
              <Row gutter={[16, 16]}>
                <Col xl={14} span={24}>
                  <Card title="视频通道" size="small" loading={channels.isLoading}>
                    <Table
                      rowKey="id"
                      size="small"
                      pagination={false}
                      dataSource={channels.data || []}
                      columns={[
                        { title: '通道', dataIndex: 'name', render: (value, row: VideoChannel) => <Space direction="vertical" size={0}><span>{value}</span><Typography.Text type="secondary">{row.code}</Typography.Text></Space> },
                        { title: '来源', dataIndex: 'source_type', render: (value) => SOURCE_TYPE[value] || value },
                        { title: '状态', dataIndex: 'status', render: (value) => <Tag color={CHANNEL_STATUS[value]?.color}>{CHANNEL_STATUS[value]?.text || value}</Tag> },
                        { title: '云台 / 预置位', render: (_: unknown, row: VideoChannel) => row.ptz_supported ? `支持 · ${row.presets.length} 个预置位` : '不支持' },
                        { title: '最近画面', dataIndex: 'last_frame_at', render: (value) => value ? formatBusinessTime(value) : '无' },
                      ]}
                      expandable={{ expandedRowRender: (row) => <Typography.Paragraph type="secondary" className="vg-note">{row.note || '未登记说明'}；通道编号：{row.channel_ref || '未填写'}。</Typography.Paragraph> }}
                    />
                    <Typography.Paragraph type="secondary" className="vg-note">云台与预置位需 GB28181/WVP 或 ONVIF 接入。</Typography.Paragraph>
                  </Card>
                </Col>
                <Col xl={10} span={24}>
                  <Card title={`水尺标定${point ? ` · ${point.station_name}` : ''}`} size="small" loading={detail.isLoading}>
                    {!calibration ? (
                      <Empty description="尚未配置水尺标定">
                        {canReview && point?.channel_id ? (
                          <Button type="primary" onClick={() => {
                            calibrationCreateForm.setFieldsValue({ gauge_type: 'decimal_e', unit: 'm', correction_m: 0, status: 'uncalibrated', scene_name: point.station_name });
                            setCalibrationOpen(true);
                          }}>新建标定</Button>
                        ) : (
                          <Typography.Text type="secondary">先为水尺点位绑定视频通道，再登记标定。</Typography.Text>
                        )}
                      </Empty>
                    ) : (
                      <>
                        <Space wrap className="section-row">
                          <Tag color={CALIBRATION_STATUS[calibration.status]?.color}>{CALIBRATION_STATUS[calibration.status]?.text || calibration.status}</Tag>
                          <Tag>{GAUGE_TYPE[calibration.gauge_type] || calibration.gauge_type}</Tag>
                          {calibration.calibrated_at && <Typography.Text type="secondary">{formatBusinessTime(calibration.calibrated_at)} 由 {calibration.calibrated_by || '—'} 标定</Typography.Text>}
                        </Space>
                        <Form
                          key={calibration.id}
                          name="gauge-calibration"
                          form={calibrationForm}
                          layout="vertical"
                          initialValues={{ gauge_type: calibration.gauge_type, base_value_m: calibration.base_value_m ?? undefined, correction_m: calibration.correction_m, scene_name: calibration.scene_name, status: calibration.status, note: calibration.note }}
                          onFinish={(values) => saveCalibration.mutate({ id: calibration.id, values })}
                          disabled={!canReview}
                        >
                          <Row gutter={12}>
                            <Col span={12}><Form.Item name="gauge_type" label="水尺类型"><Select options={Object.entries(GAUGE_TYPE).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
                            <Col span={12}><Form.Item name="status" label="标定状态"><Select options={Object.entries(CALIBRATION_STATUS).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
                          </Row>
                          <Row gutter={12}>
                            <Col span={12}><Form.Item name="base_value_m" label="水位基值（m）" extra="水尺 0 米处的高程"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
                            <Col span={12}><Form.Item name="correction_m" label="修正值（m）"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
                          </Row>
                          <Form.Item name="scene_name" label="场景名称"><Input placeholder="例如：坝前水尺" /></Form.Item>
                          <Form.Item name="note" label="标定说明"><Input.TextArea rows={3} /></Form.Item>
                          {canReview && <Button type="primary" htmlType="submit" loading={saveCalibration.isPending}>保存标定</Button>}
                        </Form>
                        <Typography.Paragraph type="secondary" className="vg-note">
                          同一测站多场景、阶梯水尺按预置位标定，将在接入云台后启用；当前只登记单场景。其他尺型需要现场样本与标定验证。
                        </Typography.Paragraph>
                        {(detail.data?.calibrations || []).length > 1 && (
                          <Table
                            rowKey="id"
                            size="small"
                            pagination={false}
                            className="section-row"
                            dataSource={detail.data?.calibrations || []}
                            columns={[
                              { title: '场景', dataIndex: 'scene_name', render: (v: string) => v || '—' },
                              { title: '尺型', dataIndex: 'gauge_type', render: (v: string) => GAUGE_TYPE[v] || v },
                              { title: '状态', dataIndex: 'status', render: (v: string) => <Tag color={CALIBRATION_STATUS[v]?.color}>{CALIBRATION_STATUS[v]?.text || v}</Tag> },
                              { title: '标定时间', dataIndex: 'calibrated_at', render: (v: string | null) => v ? formatBusinessTime(v) : '未标定' },
                            ]}
                            locale={{ emptyText: '暂无标定历史' }}
                          />
                        )}
                      </>
                    )}
                  </Card>
                </Col>
              </Row>
            ),
          },
          {
            key: 'diagnostics',
            label: `异常排查${allDiagnostics.length ? `（${allDiagnostics.length}）` : ''}`,
            children: (
              <Card size="small" title="识别与接入诊断">
                <Table
                  rowKey="code"
                  size="small"
                  pagination={false}
                  dataSource={groupedDiagnostics}
                  columns={[
                    { title: '级别', dataIndex: 'level', width: 90, render: (value) => <Tag color={DIAGNOSTIC_COLOR[value]}>{value === 'error' ? '异常' : value === 'warn' ? '注意' : '说明'}</Tag> },
                    { title: '诊断项', dataIndex: 'label', width: 240 },
                    { title: '涉及点位', dataIndex: 'stations', width: 240, render: (value: string[]) => value.join('、') },
                    { title: '处理建议', dataIndex: 'detail' },
                    {
                      title: '操作', key: 'actions', width: 130, render: (_: unknown, row: GroupedDiagnostic) => {
                        if (row.code.startsWith('channel_') || row.code === 'calibration_pending') {
                          return <Button type="link" size="small" onClick={() => setActiveTab('devices')}>去设备与标定</Button>;
                        }
                        if (row.stations.length === 1 && row.station_id) {
                          return <Button type="link" size="small" onClick={() => { setSelected(row.station_id); setActiveTab('points'); setImageMode('annotated'); }}>查看点位</Button>;
                        }
                        return <Button type="link" size="small" onClick={() => setActiveTab('points')}>去点位值守</Button>;
                      },
                    },
                  ]}
                  locale={{ emptyText: '当前没有诊断项' }}
                />
              </Card>
            ),
          },
        ]}
      />

      <Modal title={`识别样图${point ? ` · ${point.station_name}` : ''}`} open={recognizeOpen} onCancel={() => setRecognizeOpen(false)} onOk={() => void recognizeForm.submit()} okText="开始识别" confirmLoading={recognize.isPending} destroyOnClose>
        <Form name="gauge-recognize" form={recognizeForm} layout="vertical" onFinish={(values) => recognize.mutate(values)}>
          <Form.Item name="sample_id" label="样图" rules={[{ required: true }]}>
            <Select options={sampleOptions.map((option) => ({ value: option.value, label: option.label }))} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={`复核历史 · 识别记录 #${historyReading?.id || ''}`}
        open={Boolean(historyReading)}
        onCancel={() => setHistoryReading(null)}
        footer={null}
        width={720}
        destroyOnClose
      >
        <Table
          rowKey={(row: GaugeReviewHistory) => `${row.reviewed_at || ''}-${row.decision}-${row.reviewer}`}
          size="small"
          loading={reviews.isLoading}
          dataSource={reviews.data || []}
          pagination={{ pageSize: 6, hideOnSinglePage: true }}
          columns={[
            { title: '复核时间', dataIndex: 'reviewed_at', width: 160, render: (value) => value ? formatBusinessTime(value) : '—' },
            { title: '结论', dataIndex: 'decision', width: 100, render: (value) => <Tag color={REVIEW_STATUS[value]?.color}>{REVIEW_STATUS[value]?.text || value}</Tag> },
            { title: '人工读数', dataIndex: 'value_m', width: 100, render: (value) => value == null ? '—' : `${levelText(value)} m` },
            { title: '说明', dataIndex: 'note', render: (value) => value || '—' },
            { title: '复核人', dataIndex: 'reviewer', width: 110, render: (value) => value || '—' },
          ]}
          locale={{ emptyText: '尚无复核记录' }}
        />
      </Modal>

      <Modal title="新建水尺标定" open={calibrationOpen} onCancel={() => setCalibrationOpen(false)} onOk={() => void calibrationCreateForm.submit()}
        okText="保存标定" confirmLoading={createCalibration.isPending} destroyOnClose>
        <Form name="gauge-calibration-create" form={calibrationCreateForm} layout="vertical" onFinish={(values) => createCalibration.mutate({
          ...values,
          station_id: point?.station_id,
          channel_id: point?.channel_id,
        })}>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="gauge_type" label="水尺类型"><Select options={Object.entries(GAUGE_TYPE).map(([value, label]) => ({ value, label }))} /></Form.Item></Col>
            <Col span={12}><Form.Item name="status" label="标定状态"><Select options={Object.entries(CALIBRATION_STATUS).map(([value, item]) => ({ value, label: item.text }))} /></Form.Item></Col>
          </Row>
          <Row gutter={12}>
            <Col span={12}><Form.Item name="base_value_m" label="水位基值（m）" extra="水尺 0 米处的高程"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
            <Col span={12}><Form.Item name="correction_m" label="修正值（m）"><InputNumber style={{ width: '100%' }} /></Form.Item></Col>
          </Row>
          <Form.Item name="scene_name" label="场景名称"><Input placeholder="例如：坝前水尺" /></Form.Item>
          <Form.Item name="note" label="标定说明"><Input.TextArea rows={2} /></Form.Item>
          <Typography.Text type="secondary">启用比测（已配置/已验证）前必须填写水位基值；标定只登记现场结果，平台不做自动识别。</Typography.Text>
        </Form>
      </Modal>

      <Modal title="人工复核" open={Boolean(reviewing)} onCancel={() => setReviewing(null)} onOk={() => void reviewForm.submit()} okText="保存复核" confirmLoading={review.isPending} destroyOnClose>
        <Typography.Paragraph type="secondary">复核会记录账号与时间，不覆盖算法原始读数。</Typography.Paragraph>
        <Form name="gauge-review" form={reviewForm} layout="vertical" onFinish={(values) => reviewing && review.mutate({ id: reviewing.id, values })}>
          <Form.Item name="decision" label="复核结论" rules={[{ required: true }]}>
            <Radio.Group options={[{ value: 'confirmed', label: '认可读数' }, { value: 'corrected', label: '填写人工读数' }, { value: 'rejected', label: '判定无效' }]} />
          </Form.Item>
          <Form.Item name="value_m" label="人工读数（m）" dependencies={['decision']} rules={[{ validator: (_, value) => reviewForm.getFieldValue('decision') === 'corrected' && (value === null || value === undefined) ? Promise.reject(new Error('修正读数时必须填写人工读数')) : Promise.resolve() }]}>
            <InputNumber min={0} max={100} step={0.001} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="note" label="复核说明"><Input.TextArea rows={3} placeholder="例如：人工读尺 0.37 m，水线清晰" /></Form.Item>
        </Form>
      </Modal>

    </div>
  );
}
