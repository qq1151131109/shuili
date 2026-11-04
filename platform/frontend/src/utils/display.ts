const FIELD_LABELS: Record<string, string> = {
  station_total: '测站总数', station_online: '在线测站', online_rate: '在线率', measurement_24h: '24 小时观测',
  data_first: '首次观测', data_last: '最近观测', alarm_open: '未闭环预警', alarm_by_level: '预警级别分布',
  hazard_open: '未闭环隐患', hazard_closed: '已关闭隐患', inspection_open: '巡检待办', inspection_overdue: '巡检逾期',
  active_users: '有效账号', dike_segments: '堤防分段', dike_high_risk: '高风险堤防', risk_sources_open: '未闭环危险源',
  risk_major: '重大危险源', emergency_resources: '应急资源', maintenance_overdue: '逾期工单', assets_fault: '异常资产', appraisals_expiring: '鉴定临期或过期',
  risk_sources: '危险源', by_level: '风险等级', by_category: '风险类别', controlled: '已管控', review_overdue: '复核超期',
  resources: '应急资源', teams: '应急队伍', materials: '应急物资', resource_shortage: '资源短缺', disposals: '处置记录',
  resolved: '已解决', ongoing: '进行中', reviews: '研判会商', segment_count: '分段数量', total_length_km: '总长度（公里）',
  open_hazards: '未闭环隐患', missing_owner: '缺少责任人', recently_inspected: '近期已巡查', coverage_rate: '巡查覆盖率',
  assets: '工程资产', maintenance: '维护工单', appraisals: '安全鉴定', spare_parts: '备件库存', contracts: '服务合同', platform_checks: '平台巡检',
  responsibilities: '责任体系', systems: '制度体系', training: '培训考核', coverage: '全覆盖', elements: '全要素', process: '全过程', all_weather: '全天候',
  forecast: '预报', warning: '预警', rehearsal: '预演', plan: '预案', project: '工程', resource: '资源', fund: '资金', team: '队伍',
  current: '当前观测', assumptions: '模型假设', thresholds: '控制阈值', series: '过程序列', warnings: '风险提示',
  rain_mm: '雨量', inflow_m3s: '入流', outflow_m3s: '出流', gate_pct: '闸门开度', final_level: '期末水位', change: '水位变化',
  drop: '水位降幅', released_wan_m3: '下泄水量', time_to_flood_limit_h: '预计触及汛限', time_to_crest_h: '预计触及坝顶', max_outflow_m3s: '最大出流',
  station: '测站', metric: '指标', source: '来源', status: '状态', result: '结果', category: '类别', title: '标题', note: '说明', responsible: '责任人', location: '位置', unit: '单位',
  rain_source: '雨量来源', rain_issued_at: '预报发布时间', rain_is_demo: '演示预报', rain_cover_hours: '预报覆盖时长 (小时)', rain_forecast_total_mm: '预报面雨量',
};

const ENUM_LABELS: Record<string, string> = {
  water_level: '水位', water_level_up: '坝上水位', water_level_down: '下游水位', rainfall: '雨量', rainfall_1h: '1小时雨量', rainfall_24h: '24小时雨量',
  flow: '流量', outflow_total: '总出库流量', pore_pressure: '渗压', displacement: '位移', seepage: '渗流量', temperature: '环境量', gate: '闸门',
  gate_load: '启闭机荷重', gate_state: '闸门启闭状态', gate_limit: '闸门限位', power_status: '备用电源状态',
  soil_moisture: '墒情', evaporation: '蒸发量', groundwater: '地下水位',
  normal: '正常', abnormal: '异常', fault: '故障', open: '未闭环', closed: '已关闭', pending: '待处理', in_progress: '进行中',
  done: '已完成', overdue: '已逾期', partial: '部分完成', ok: '已完成', gap: '待补齐', watch: '关注', risk: '风险', good: '良好', healthy: '健康',
  major: '重大', high: '较大', medium: '一般', low: '较低', daily: '每日', weekly: '每周', monthly: '每月',
  civil: '土建', communication: '通信', lightning: '防雷接地', video: '视频监控', clean: '清淤', termite: '白蚁防治', mow: '除草', repair: '维修', inspection: '检查',
  sent: '已发送', failed: '失败', skipped: '未发送', registered: '已登记', expired: '已过期', missing: '缺失', ready: '可用', unavailable: '不可用',
  suspect: '可疑', bad: '剔除',
  in_stock: '在库', out_stock: '已出库', recycle: '回收', scrap: '报废', retired: '已报废',
  shortage: '短缺', escalated: '已上报', maintenance: '维修中', large: '大型',
  small1: '小(1)型', small2: '小(2)型', large1: '大(1)型', large2: '大(2)型',
  pending_approval: '待审批', approved: '已批准', rejected: '已驳回', cancelled: '已撤销',
  enabled: '已启用', disabled: '未启用', active: '启用', inactive: '停用', online: '在线', offline: '离线', decommissioned: '已停用', material: '物资', equipment: '设备', system: '制度', training: '培训', funding: '资金', drill: '演练', review: '复核',
  dam: '大坝', upstream_slope: '上游坝坡', downstream_slope: '下游坝坡', outlet: '放水涵管', toe: '坝脚', dike: '堤防', spillway: '溢洪道', power: '供电', other: '其他', rate: '变化率', trend: '趋势', threshold: '阈值', forecast: '外推预警', 'forecast-rainfall': '预报雨量预警', compound: '复合条件',
  controlled: '已管控', resolved: '已解决', ongoing: '进行中', wecom: '企业微信', webhook: '通知接口', sms: '短信', email: '邮件',
  seed: '演示种子', 'demo-refresh': '演示刷新', 'demo-heartbeat': '演示心跳', 'demo-full': '演示补数',
  sl651: 'SL651 报文', 'sl651-tcp': 'SL651 报文（TCP）', manual: '人工录入', api: '接口接入',
  slope: '边坡',
};

export const RESERVOIR_TYPES: Record<string, string> = {
  large: '大型', large1: '大(1)型', large2: '大(2)型', medium: '中型', small1: '小(1)型', small2: '小(2)型',
};

/** 水库规模：优先按规模档位显示，未知值原样返回，避免把 medium 当成严重程度“一般”。 */
export function reservoirTypeLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return '未登记';
  return RESERVOIR_TYPES[String(value)] || String(value);
}

export function fieldLabel(value: unknown): string {
  const key = String(value ?? '');
  return FIELD_LABELS[key] || ENUM_LABELS[key] || key.replaceAll('_', ' ') || '—';
}

export function enumLabel(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  return ENUM_LABELS[String(value)] || FIELD_LABELS[String(value)] || String(value);
}

export function formatValue(value: unknown, decimals = 2, unit?: string): string {
  if (value === null || value === undefined || value === '') return '暂无数据';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '暂无数据';
    return `${value.toFixed(Math.min(8, Math.max(0, decimals)))}${unit ? ` ${unit}` : ''}`;
  }
  if (typeof value === 'boolean') return value ? '是' : '否';
  return String(value);
}

export function formatBusinessTime(value: unknown): string {
  if (!value) return '暂无数据';
  const input = String(value);
  // 无偏移量的时间是平台业务时间；有偏移量的时间才转换到上海时区。
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(input)) return input.replace('T', ' ').slice(0, 16);
  const date = new Date(input);
  if (!Number.isFinite(date.getTime())) return '暂无数据';
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}

export function formatSummaryValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '暂无数据';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value)) return value.map(formatSummaryValue).join('；') || '暂无记录';
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${fieldLabel(key)}：${formatSummaryValue(item)}`).join('；') || '暂无记录';
  }
  return enumLabel(value);
}
