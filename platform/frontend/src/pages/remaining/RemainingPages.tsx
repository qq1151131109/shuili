import { DownloadOutlined, PlayCircleOutlined, SendOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Col, Empty, Form, Input, List, Progress, Row, Select, Space, Statistic, Table, Tag, Typography, message } from 'antd';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapContainer, CircleMarker, Popup, useMap } from 'react-leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useMemo, useState } from 'react';
import { api, download, jsonBody } from '../../api/client';
import { PageHeader } from '../../components/PageChrome';
import { useAuth } from '../../auth/AuthProvider';
import { useSite } from '../../sites/SiteProvider';

const LABELS: Record<string, string> = {
  risk_sources: '危险源', by_level: '风险等级', by_category: '风险类别', controlled: '已管控', review_overdue: '复核超期', resources: '应急资源', teams: '应急队伍', materials: '应急物资', resource_shortage: '资源短缺', disposals: '处置记录', resolved: '已解决', ongoing: '进行中', hazard_open: '未闭环隐患', reviews: '研判会商',
  dam: '大坝', dike: '堤防', power: '供电', spillway: '溢洪道', termite: '白蚁', communication: '通信', open: '未闭环', closed: '已关闭', high: '较大', major: '重大', medium: '一般', low: '低', pending: '待开始', in_progress: '进行中', done: '已完成', overdue: '已逾期', threshold: '阈值', rate: '变化率', trend: '趋势', forecast: '外推预警', compound: '复合条件', water_level: '水位', rainfall: '雨量', pore_pressure: '渗压', displacement: '位移', gate: '闸门开度', normal: '正常', abnormal: '异常', partial: '部分完成', ok: '已完成', watch: '关注', risk: '风险',
};

function labelFor(value: unknown) {
  return LABELS[String(value)] || String(value ?? '—');
}

function matrixInfo(value: unknown) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const item = value as Record<string, unknown>;
    const description = item.note ?? item.value ?? item.description ?? item.name ?? '已登记';
    const status = item.status ?? 'partial';
    return { description: typeof description === 'string' ? description : JSON.stringify(description), status: String(status) };
  }
  if (Array.isArray(value)) {
    return { description: value.length ? `已登记 ${value.length} 项` : '暂无记录', status: value.length ? 'ok' : 'partial' };
  }
  return { description: String(value ?? '—'), status: 'partial' };
}

function renderSummaryValue(value: unknown): string {
  if (value && typeof value === 'object') {
    if (Array.isArray(value)) return `${value.length} 项`;
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length ? entries.map(([key, item]) => `${labelFor(key)}：${typeof item === 'object' ? renderSummaryValue(item) : String(item ?? '—')}`).join('；') : '—';
  }
  return String(value ?? '—');
}

export function MatrixPage() {
  const { siteId } = useSite();
  const query = useQuery({ queryKey: ['matrix', siteId], queryFn: () => api<Record<string, any>>(`/api/matrix/overview?site_id=${siteId}`), enabled: Boolean(siteId) });
  const data = query.data;
  const cards = data ? Object.entries(data.summary || {}).map(([key, value]) => ({ key, value })) : [];
  return <div className="page-wrap"><PageHeader title="运行管理矩阵" description="四全、四制、四预、四管与六项机制" />{query.isError ? <Alert type="error" message="矩阵数据加载失败" /> : <><Row gutter={[16, 16]}>{cards.map((item) => <Col xs={12} xl={6} key={item.key}><Card><Statistic title={labelFor(item.key)} value={typeof item.value === 'number' ? item.value : renderSummaryValue(item.value)} /></Card></Col>)}</Row><Row gutter={[16, 16]} className="section-row"><Col xs={24} xl={14}><Card title="四全 / 四制 / 四预 / 四管"><List dataSource={Object.entries(data?.siquan || {}).concat(Object.entries(data?.siyu || {}), Object.entries(data?.sizhi || {}), Object.entries(data?.siguan || {}))} renderItem={([key, value]) => { const info = matrixInfo(value); return <List.Item><List.Item.Meta title={labelFor(key)} description={info.description} /><Tag color={info.status === 'ok' ? 'success' : 'warning'}>{labelFor(info.status)}</Tag></List.Item>; }} /></Card></Col><Col xs={24} xl={10}><Card title={`差距清单 ${data?.gaps?.length || 0} 项`}><List dataSource={data?.gaps || []} renderItem={(item: string) => <List.Item>{item}</List.Item>} /></Card></Col></Row></>}</div>;
}

export function RiskPage() {
  const { siteId } = useSite();
  const board = useQuery({ queryKey: ['risk-board', siteId], queryFn: () => api<Record<string, any>>(`/api/risk/board?site_id=${siteId}`), enabled: Boolean(siteId) });
  const sources = useQuery({ queryKey: ['risk-sources', siteId], queryFn: () => api<any[]>(`/api/risk/sources?site_id=${siteId}`), enabled: Boolean(siteId) });
  return <div className="page-wrap"><PageHeader title="风险防控" description="危险源、六项机制、应急资源与处置闭环" /><Row gutter={[16, 16]}>{Object.entries(board.data?.summary || {}).map(([key, value]) => <Col xs={12} xl={6} key={key}><Card><Statistic title={labelFor(key)} value={typeof value === 'number' ? value : renderSummaryValue(value)} /></Card></Col>)}</Row><div className="section-row"><Card title={`危险源清单 ${sources.data?.length || 0} 项`}><Table rowKey="id" loading={sources.isLoading} dataSource={sources.data || []} columns={[{ title: '编号', dataIndex: 'code' }, { title: '名称', dataIndex: 'name' }, { title: '类别', dataIndex: 'category' }, { title: '等级', dataIndex: 'risk_level', render: (value) => <Tag color={value === 'major' ? 'red' : value === 'high' ? 'orange' : 'blue'}>{labelFor(value)}</Tag> }, { title: '状态', dataIndex: 'status' }, { title: '责任人', dataIndex: 'responsible' }]} /></Card></div><div className="section-row"><Card title="六项机制"><Row gutter={[12, 12]}>{(board.data?.mechanisms || []).map((item: any) => <Col xs={24} md={12} xl={8} key={item.key}><Card size="small" title={item.name || labelFor(item.key)} extra={<Tag color={item.status === 'ok' ? 'success' : 'warning'}>{labelFor(item.status)}</Tag>}><Typography.Text>{renderSummaryValue(item.value)}</Typography.Text><Typography.Paragraph type="secondary">{item.note || '—'}</Typography.Paragraph></Card></Col>)}</Row></Card></div></div>;
}

export function DikePage() {
  const { siteId } = useSite();
  const summary = useQuery({ queryKey: ['dike-summary', siteId], queryFn: () => api<Record<string, any>>(`/api/dike/summary?site_id=${siteId}`), enabled: Boolean(siteId) });
  const segments = useQuery({ queryKey: ['dikes', siteId], queryFn: () => api<any[]>(`/api/dike/segments?site_id=${siteId}`), enabled: Boolean(siteId) });
  return <div className="page-wrap"><PageHeader title="堤防运管" description="分段台账、风险、责任人与巡查" /><Row gutter={[16, 16]}>{Object.entries(summary.data || {}).filter(([, value]) => typeof value !== 'object').map(([key, value]) => <Col xs={12} xl={6} key={key}><Card><Statistic title={labelFor(key)} value={typeof value === 'number' ? value : renderSummaryValue(value)} /></Card></Col>)}</Row><div className="section-row"><Card title={`堤防分段 ${segments.data?.length || 0} 段`}><Table rowKey="id" loading={segments.isLoading} dataSource={segments.data || []} columns={[{ title: '编码', dataIndex: 'code' }, { title: '名称', dataIndex: 'name' }, { title: '长度(km)', dataIndex: 'length_km' }, { title: '风险', dataIndex: 'risk_level' }, { title: '状态', dataIndex: 'status' }, { title: '责任人', dataIndex: 'responsible' }]} /></Card></div></div>;
}

export function OperationsPage() {
  const { siteId } = useSite();
  const summary = useQuery({ queryKey: ['operations-summary', siteId], queryFn: () => api<Record<string, any>>(`/api/ops/summary?site_id=${siteId}`), enabled: Boolean(siteId) });
  const assets = useQuery({ queryKey: ['assets', siteId], queryFn: () => api<any[]>(`/api/ops/assets?site_id=${siteId}`), enabled: Boolean(siteId) });
  const data = summary.data;
  return <div className="page-wrap"><PageHeader title="管护运维" description="工程资产、物业化管护、档案鉴定与 SLA" /><Card className="health-card"><Row align="middle" gutter={24}><Col><Progress type="circle" percent={data?.health_score || 0} status={(data?.health_level === 'risk' ? 'exception' : data?.health_level === 'watch' ? 'normal' : 'success') as any} /></Col><Col flex="auto"><Typography.Title level={3}>运维健康分</Typography.Title><List size="small" dataSource={data?.issues || []} renderItem={(item: string) => <List.Item>{item}</List.Item>} /></Col></Row></Card><Row gutter={[16, 16]} className="section-row">{['assets', 'maintenance', 'appraisals', 'spare_parts', 'contracts'].map((key) => <Col xs={12} xl={6} key={key}><Card><Statistic title={key} value={data?.[key]?.total ?? data?.[key]?.pending ?? 0} /><Typography.Text type="secondary">待处理 / 到期 / 低库存状态详见明细</Typography.Text></Card></Col>)}</Row><div className="section-row"><Card title={`工程资产 ${assets.data?.length || 0} 项`}><Table rowKey="id" loading={assets.isLoading} dataSource={assets.data || []} columns={[{ title: '编码', dataIndex: 'code' }, { title: '名称', dataIndex: 'name' }, { title: '类别', dataIndex: 'category' }, { title: '状态', dataIndex: 'status' }, { title: '责任人', dataIndex: 'responsible' }]} /></Card></div></div>;
}

export function ForecastPage() {
  const { siteId } = useSite();
  const [hours, setHours] = useState(24);
  const forecast = useQuery({ queryKey: ['forecast', siteId, hours], queryFn: () => api<Record<string, any>>(`/api/forecast/reservoir?site_id=${siteId}&hours=${hours}&runoff_coeff=0.55`), enabled: Boolean(siteId) });
  const rehearsal = useQuery({ queryKey: ['rehearsal', siteId], queryFn: () => api<Record<string, any>>(`/api/forecast/rehearsal?site_id=${siteId}&gate_pct=50&hours=12`), enabled: Boolean(siteId) });
  const result = forecast.data;
  return <div className="page-wrap"><PageHeader title="预报预演" description="简化水量平衡与闸门情景预演" extra={<SelectHours value={hours} onChange={setHours} />} /><Alert type="warning" showIcon message="使用限制" description="当前为简化外推，非专业洪水预报、不得作为调度依据。" /><Row gutter={[16, 16]} className="section-row"><Col xs={24} xl={16}><Card title={`水位预报过程 · ${hours} 小时`}>{result?.configured ? <List size="small" dataSource={(result.series || []).slice(-12)} renderItem={(item: any) => <List.Item><span>{item.ts?.slice(5, 16).replace('T', ' ')}</span><Tag color="blue">{item.level} m</Tag></List.Item>} /> : <Empty description={result?.warning || '暂无有效水位观测，无法计算'} />}</Card></Col><Col xs={24} xl={8}><Card title="模型假设与阈值"><pre className="json-card">{JSON.stringify(result?.thresholds || {}, null, 2)}</pre></Card></Col></Row><div className="section-row"><Card title="闸门情景预演">{rehearsal.data?.configured ? <Row gutter={16}>{Object.entries(rehearsal.data.summary || {}).map(([key, value]) => <Col span={8} key={key}><Statistic title={key} value={String(value)} /></Col>)}</Row> : <Empty description={rehearsal.data?.warning || '暂无水位观测，无法预演'} />}</Card></div></div>;
}
function SelectHours({ value, onChange }: { value: number; onChange: (value: number) => void }) { return <Select value={value} onChange={onChange} options={[6, 12, 24, 48, 72].map((item) => ({ value: item, label: `${item} 小时` }))} />; }

export function ManagementPage() { const { siteId } = useSite(); const query = useQuery({ queryKey: ['management', siteId], queryFn: () => api<any[]>(`/api/management-records?site_id=${siteId}`), enabled: Boolean(siteId) }); return <div className="page-wrap"><PageHeader title="管理台账" description="制度、培训、资金、预案与演练" /><Card title={`台账记录 ${query.data?.length || 0} 条`}><Table rowKey="id" loading={query.isLoading} dataSource={query.data || []} columns={[{ title: '类别', dataIndex: 'category' }, { title: '名称', dataIndex: 'title' }, { title: '状态', dataIndex: 'status' }, { title: '日期', dataIndex: 'occurred_on' }, { title: '备注', dataIndex: 'note' }]} /></Card></div>; }

export function AssistantPage() { const { siteId } = useSite(); const [messages, setMessages] = useState<{ role: string; text: string }[]>([]); const [value, setValue] = useState(''); async function ask() { if (!value.trim()) return; const question = value.trim(); setValue(''); setMessages((items) => [...items, { role: 'user', text: question }]); const result = await api<{ answer: string }>('/api/assistant/ask', { method: 'POST', body: jsonBody({ site_id: siteId, question }) }); setMessages((items) => [...items, { role: 'assistant', text: result.answer }]); } return <div className="page-wrap"><PageHeader title="AI 助手" description="基于平台数据与知识库的问答" /><Card className="assistant-card"><List dataSource={messages} locale={{ emptyText: <Empty description="可以询问当前水位、预警、巡检和矩阵进度" /> }} renderItem={(item) => <List.Item><Tag color={item.role === 'user' ? 'blue' : 'green'}>{item.role === 'user' ? '我' : '助手'}</Tag><Typography.Paragraph>{item.text}</Typography.Paragraph></List.Item>} /><Form onFinish={() => void ask()} layout="inline"><Form.Item style={{ flex: 1 }}><Input value={value} onChange={(event) => setValue(event.target.value)} placeholder="例如：当前水位是多少？" /></Form.Item><Button type="primary" htmlType="submit" icon={<SendOutlined />}>发送</Button></Form></Card></div>; }

export function ReportsPage() { const { siteId, stations } = useSite(); const water = stations.find((station) => station.metric === 'water_level'); const rain = stations.find((station) => station.metric === 'rainfall'); const files = [{ key: 'water', title: '水位月报', path: `/api/reports/water-level.xlsx?site_id=${siteId}&station_id=${water?.id || ''}&year=2026&month=10`, name: '水位月报.xlsx' }, { key: 'rain', title: '雨量月报', path: `/api/reports/rainfall.xlsx?site_id=${siteId}&station_id=${rain?.id || ''}&year=2026&month=10`, name: '雨量月报.xlsx' }, { key: 'safety', title: '安全监测汇总', path: `/api/reports/safety.xlsx?site_id=${siteId}`, name: '安全监测汇总.xlsx' }, { key: 'integrity', title: '整编报告 HTML', path: `/api/reports/integrity.html?site_id=${siteId}&year=2026&month=10`, name: '整编报告.html' }, { key: 'docx', title: '整编报告 Word', path: `/api/reports/integrity.docx?site_id=${siteId}&year=2026&month=10`, name: '整编报告.docx' }]; return <div className="page-wrap"><PageHeader title="报表" description="月报、安全汇总与整编交付" /><Row gutter={[16, 16]}>{files.map((file) => <Col xs={24} sm={12} xl={8} key={file.key}><Card title={file.title} extra={<Button icon={<DownloadOutlined />} onClick={() => void download(file.path, file.name)}>下载</Button>}><Typography.Text type="secondary">数据来自平台接入测站，正式归档前需人工复核。</Typography.Text></Card></Col>)}</Row><Alert className="section-row" type="info" showIcon message="整编结论需人工复核" description="当前报表已包含主要表式与附图，正式归档仍需补齐检定证书、人工复核和单位盖章。" /></div>; }

export function GisPage() { const { siteId, site, stations } = useSite(); const snapshot = useQuery({ queryKey: ['gis-snapshot', siteId], queryFn: () => api<any>(`/api/twin/snapshot?site_id=${siteId}&points=2`), enabled: Boolean(siteId) }); const center: [number, number] = [site?.lat || 30.25, site?.lon || 119.95]; return <div className="page-wrap"><PageHeader title="一张图" description="离线矢量底图与测点态势" /><Card><div className="map-shell"><MapContainer center={center} zoom={12} scrollWheelZoom style={{ height: 520, width: '100%' }}><MapCenter center={center} />{(snapshot.data?.stations || stations).map((station: any, index: number) => <CircleMarker key={station.id || index} center={[station.lat || center[0] + index * .001, station.lon || center[1] + index * .001]} pathOptions={{ color: station.tone === 'danger' ? '#bd3d39' : '#1684a5' }}><Popup><b>{station.name}</b><br />{station.metric_label || station.metric} · {station.value ?? '—'} {station.unit}</Popup></CircleMarker>)}</MapContainer></div><Typography.Paragraph type="secondary">测点坐标、库区范围和危险源位置在未接入真实测绘数据时为示意，不用于调度决策。</Typography.Paragraph></Card></div>; }
function MapCenter({ center }: { center: [number, number] }) { const map = useMap(); useEffect(() => { map.setView(center); }, [center, map]); return null; }

export function TwinPage() { const { siteId } = useSite(); const [token, setToken] = useState(''); useEffect(() => { if (!siteId) return; api<{ token: string }>(`/api/auth/twin-token?site_id=${siteId}`).then((result) => setToken(result.token)); }, [siteId]); const url = 'http://127.0.0.1:8100/#/plugins/reservoir/reservoir'; useEffect(() => { const listener = (event: MessageEvent) => { if (event.origin !== 'http://127.0.0.1:8100' || event.data?.type !== 'ros:twin-ready' || !token) return; (event.source as Window | null)?.postMessage({ type: 'ros:auth', platformUrl: window.location.origin, token, siteId }, event.origin); }; window.addEventListener('message', listener); return () => window.removeEventListener('message', listener); }, [siteId, token]); return <div className="page-wrap twin-page"><PageHeader title="数字孪生" description="平台实时数据 · 三维场景为示意" /><Card bodyStyle={{ padding: 0 }}><iframe title="水库数字孪生" src={url} className="twin-frame" /></Card><Alert className="section-row" type="info" showIcon message="数据边界" description="平台读数来自 API；三维地形、坝体和水尺为程序化示意，不是真实测绘成果。" /></div>; }

export function InspectionPage() { const { siteId } = useSite(); const { user } = useAuth(); const client = useQueryClient(); const tasks = useQuery({ queryKey: ['inspection-tasks', siteId], queryFn: () => api<any[]>(`/api/inspection/tasks?site_id=${siteId}`), enabled: Boolean(siteId) }); const hazards = useQuery({ queryKey: ['inspection-hazards', siteId], queryFn: () => api<any[]>(`/api/inspection/hazards?site_id=${siteId}`), enabled: Boolean(siteId) }); async function start(id: number) { await api(`/api/inspection/tasks/${id}/start`, { method: 'POST' }); message.success('任务已开始'); await client.invalidateQueries({ queryKey: ['inspection-tasks', siteId] }); } return <div className="page-wrap"><PageHeader title="巡检" description="任务、记录、照片与隐患闭环" /><Row gutter={[16, 16]}><Col xs={24} xl={14}><Card title="巡检任务"><List loading={tasks.isLoading} dataSource={tasks.data || []} locale={{ emptyText: <Empty description="暂无巡检任务" /> }} renderItem={(task) => <List.Item actions={task.status === 'pending' && ['admin', 'manager', 'inspector'].includes(user?.role || '') ? [<Button icon={<PlayCircleOutlined />} onClick={() => void start(task.id)}>开始</Button>] : []}><List.Item.Meta title={task.name || `任务 ${task.id}`} description={`状态：${task.status} · 负责人：${task.assignee || '未分配'} · 截止：${task.due_at || '-'}`} /></List.Item>} /></Card></Col><Col xs={24} xl={10}><Card title={`隐患台账 ${hazards.data?.length || 0}`}><List dataSource={hazards.data || []} locale={{ emptyText: <Empty description="暂无隐患" /> }} renderItem={(item) => <List.Item><List.Item.Meta title={item.title || item.name} description={item.note || item.status} /><Tag color={item.status === 'closed' ? 'success' : 'error'}>{item.status}</Tag></List.Item>} /></Card></Col></Row><Alert className="section-row" type="info" showIcon message="离线能力" description="巡检记录支持 client_uuid 幂等；照片上传、定位和离线队列将在 React 巡检增强批次中接入，旧后台入口继续可用。" /></div>; }
