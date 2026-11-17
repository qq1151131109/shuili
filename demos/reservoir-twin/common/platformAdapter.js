/**
 * 平台数据适配器：把 /api/twin/context（及兼容的 /api/twin/snapshot）映射到三维演示的测点结构。
 *
 * 设计原则：
 * - 平台模式优先；未匹配的测点继续使用本地演示值，并在 source 中明确标注“示意”。
 * - 不修改三维场景的几何与锚点；只替换读数、过程线、tone 和数据可信度说明。
 * - token 由父窗口通过 postMessage 传入，不写入 URL、不落 localStorage。
 */

const state = {
  baseUrl: '',
  token: '',
  siteId: null,
  ready: false,
  context: null,
  snapshot: null,
  lastError: '',
}

const METRIC_TO_STATION = {
  water_level: 'level',
  water_level_down: 'tailwater',
  rainfall: 'rain',
  gate: 'gate',
  pore_pressure: 'seep',
  displacement: 'disp',
  flow: 'out',
  // 坝后渗流量并入演示测点 seepage，避免列表显示“平台暂无数据”而详情却有平台读数
  seepage_flow: 'seepage',
}

// 额外测站的名称与配色按指标取，和主测点保持同一套语义。
const METRIC_META = {
  water_level: { label: '库水位', color: '#5fe3ff', kind: 'level' },
  water_level_down: { label: '下游水位', color: '#72d8ed', kind: 'level' },
  rainfall: { label: '雨量', color: '#7fd4ff', kind: 'rain' },
  gate: { label: '闸门开度', color: '#ffd166', kind: 'gate' },
  gate_load: { label: '启闭机荷重', color: '#ffd166', kind: 'gate' },
  pore_pressure: { label: '坝体渗压', color: '#8affc1', kind: 'seep' },
  displacement: { label: '位移', color: '#c3a6ff', kind: 'disp' },
  flow: { label: '出库流量', color: '#ffa46b', kind: 'out' },
  seepage_flow: { label: '坝后渗流量', color: '#70dec3', kind: 'seepage' },
  weir_head: { label: '量水堰水位', color: '#72d8ed', kind: 'level' },
  video: { label: '视频', color: '#9fb4c7', kind: 'video' },
}

export function configurePlatform({ baseUrl, token, siteId }) {
  if (!baseUrl || !token || !siteId) return false
  state.baseUrl = String(baseUrl).replace(/\/$/, '')
  state.token = String(token)
  state.siteId = Number(siteId)
  state.ready = true
  state.lastError = ''
  return true
}

export function isPlatformReady() {
  return state.ready
}

export function platformSiteId() {
  return state.siteId
}

export function platformError() {
  return state.lastError
}

async function fetchTwin(path) {
  if (!state.ready) throw new Error('平台未配置')
  const res = await fetch(`${state.baseUrl}${path}`, {
    headers: { Authorization: `Bearer ${state.token}` },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    state.lastError = `平台返回 ${res.status}${text ? `：${text.slice(0, 120)}` : ''}`
    throw new Error(state.lastError)
  }
  state.lastError = ''
  return res.json()
}

/** 三维场景上下文：历史窗口 + 特征水位 + 派生量 + 最近预报 + 业务对象。 */
export async function loadTwinContext({ hours = 48, points = 240 } = {}) {
  const data = await fetchTwin(
    `/api/twin/context?site_id=${state.siteId}&hours=${hours}&points=${points}`,
  )
  state.context = data
  return data
}

export async function loadTwinScenarios(hours = 24) {
  return fetchTwin(`/api/twin/scenarios?site_id=${state.siteId}&hours=${hours}`)
}

/** 闸门逐孔：开度、开高、坎高程与单孔计算流量。 */
export async function loadTwinGate() {
  return fetchTwin(`/api/twin/gate?site_id=${state.siteId}`)
}

/** 量水堰：堰上水位、按堰型计算的渗流量与阈值。 */
export async function loadTwinWeir() {
  return fetchTwin(`/api/twin/weir?site_id=${state.siteId}`)
}

/** 下游洪水演进：最后一次请求结果留在 state，排障时能看到用的哪组参数。 */
export async function loadTwinFlood({ release = null, sections = 12, length = 5000 } = {}) {
  const params = new URLSearchParams({
    site_id: String(state.siteId),
    sections: String(sections),
    length_m: String(length),
  })
  if (Number.isFinite(Number(release)) && Number(release) > 0) params.set('release_m3s', String(release))
  const data = await fetchTwin(`/api/twin/flood?${params.toString()}`)
  state.flood = data
  return data
}

/** 闸门控制沙盘：只推演，服务端明确不生成指令、不下发。 */
export async function loadTwinControlSandbox({ targetLevel, durationMin = 60, mode = 'closed', opening = null, inflow = null } = {}) {
  const params = new URLSearchParams({
    site_id: String(state.siteId),
    target_level: String(targetLevel),
    duration_min: String(durationMin),
    mode,
  })
  if (Number.isFinite(Number(opening)) && opening !== null && opening !== undefined && opening !== '') {
    params.set('opening_pct', String(opening))
  }
  if (Number.isFinite(Number(inflow)) && inflow !== null && inflow !== undefined && inflow !== '') {
    params.set('inflow_m3s', String(inflow))
  }
  const data = await fetchTwin(`/api/twin/control/rehearse?${params.toString()}`)
  state.sandbox = data
  return data
}

export async function loadTwinSnapshot(points = 60) {
  const data = await fetchTwin(`/api/twin/snapshot?site_id=${state.siteId}&points=${points}`)
  state.snapshot = data
  return data
}

function ageLabel(minutes) {
  if (!Number.isFinite(minutes)) return ''
  if (minutes < 60) return `${Math.round(minutes)} 分钟前`
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} 小时前`
  return `${(minutes / 1440).toFixed(1)} 天前`
}

/** 数据是否过期：超过 2 倍上报间隔（至少 30 分钟）即视为陈旧。 */
function staleness(platform) {
  const age = Number(platform.data_age_minutes)
  const interval = Number(platform.expected_interval_minutes) || 60
  if (!Number.isFinite(age)) return { stale: false, age, label: '' }
  const limit = Math.max(interval * 2, 30)
  return { stale: age > limit, age, label: ageLabel(age) }
}

function sourceText(platform, trust) {
  if (!trust.stale) return platform.source || '平台实时'
  return `平台实时 · 数据${trust.label}`
}

/**
 * 预警等级优先，其次才是陈旧/离线灰态。
 * 顺序不能反：一个超汛限测站即使电流中断，也不该只显示灰色。
 */
function dataTone(platform, trust, hasValue) {
  if (!hasValue) return 'stale'
  if (platform.tone === 'warn' || platform.tone === 'danger') return platform.tone
  if (trust.stale || platform.status === 'offline') return 'stale'
  return platform.tone || 'normal'
}

const WATER_UNIT_WEIGHT = 9.80665

/**
 * 测点的业务显示值：渗压计按客户口径显示“测压管水位 = 测点高程 + 渗压/γw”，
 * 原始 kPa 仍保留在读数与过程线里，供换算和核查。
 */
function displayReading(platform, value, decimals) {
  if (platform.metric === 'pore_pressure') {
    const elevation = Number(platform.elevation)
    if (Number.isFinite(elevation) && Number.isFinite(value)) {
      return {
        text: (elevation + value / WATER_UNIT_WEIGHT).toFixed(2),
        unit: 'm',
        metricLabel: '测压管水位',
        pressureKpa: value,
      }
    }
  }
  return {
    text: Number.isFinite(value) ? value.toFixed(decimals) : '—',
    unit: platform.unit || '',
    metricLabel: platform.metric_label,
    pressureKpa: null,
  }
}

/** 平台里没有固定锚点的测站：保留真实站码、名称、读数与时效。 */
function extraStation(platform) {
  const meta = METRIC_META[platform.metric]
    || { label: platform.metric_label || '平台测点', color: '#9fb4c7', kind: 'misc' }
  const trust = staleness(platform)
  const hasValue = platform.value !== null && platform.value !== undefined && Number.isFinite(Number(platform.value))
  const value = hasValue ? Number(platform.value) : null
  const decimals = platform.decimals ?? 2
  const series = Array.isArray(platform.series) ? platform.series : []
  const display = hasValue ? displayReading(platform, value, decimals) : { text: '—', unit: platform.unit || '', metricLabel: platform.metric_label }
  return {
    id: `p${platform.id}`,
    platformId: platform.id,
    metric: platform.metric,
    metricLabel: display.metricLabel || meta.label,
    code: platform.code || '',
    name: platform.name || meta.label,
    unit: display.unit,
    pressureKpa: display.pressureKpa,
    decimals,
    color: meta.color,
    kind: meta.kind,
    description: `平台测点 · ${platform.metric_label || meta.label}`,
    location: '位置按测站类型示意布点，非实测坐标',
    simulated: false,
    source: hasValue ? sourceText(platform, trust) : '平台（暂无数据）',
    stale: trust.stale || !hasValue,
    dataAgeMinutes: Number.isFinite(trust.age) ? trust.age : null,
    qualityNote: platform.quality_note || '',
    value,
    text: display.text,
    tone: dataTone(platform, trust, hasValue),
    platform,
    history: series.map((point) => point.value),
    updatedAt: platform.ts || '',
  }
}

/**
 * 把平台上下文/快照合并进演示测点。
 * @param {object} payload /api/twin/context 或 /api/twin/snapshot 响应
 * @param {Array} demoStations buildStationReadings 生成的本地测点
 * @returns {{stations: Array, series: Object, seriesPoints: Object, site: object, alarms: Array}}
 */
export function mergeSnapshot(payload, demoStations) {
  const demoIds = new Set(demoStations.map((item) => item.id))
  const byMetric = new Map()
  for (const platformStation of payload.stations || []) {
    const id = METRIC_TO_STATION[platformStation.metric]
    // 没有对应演示测点时不能当作主测点吞掉，否则这个站在三维里直接消失。
    if (!id || !demoIds.has(id) || byMetric.has(id)) continue
    byMetric.set(id, platformStation)
  }
  // 同一个指标下其余的测站不再丢弃，按类型放到位示意图里。
  const primaryIds = new Set([...byMetric.values()].map((item) => item.id))
  const extraStations = (payload.stations || [])
    .filter((item) => !primaryIds.has(item.id))
    .map(extraStation)

  const series = {}
  const seriesPoints = {}
  const stations = demoStations.map((demo) => {
    const platform = byMetric.get(demo.id)
    if (!platform || platform.value === null || platform.value === undefined) {
      return { ...demo, simulated: true, source: '平台暂无数据' }
    }
    const decimals = platform.decimals ?? demo.decimals
    const value = Number(platform.value)
    const display = displayReading(platform, value, decimals)
    const trust = staleness(platform)
    seriesPoints[demo.id] = platform.series || []
    series[demo.id] = (platform.series || []).map((point) => point.value)
    return {
      ...demo,
      // 站名与站码以平台为准，避免三维里出现平台查不到的演示编号。
      name: platform.name || demo.name,
      code: platform.code || demo.code,
      platformId: platform.id,
      simulated: false,
      source: sourceText(platform, trust),
      stale: trust.stale,
      dataAgeMinutes: Number.isFinite(trust.age) ? trust.age : null,
      qualityNote: platform.quality_note || '',
      value,
      text: display.text,
      unit: display.unit || demo.unit,
      metricLabel: display.metricLabel || demo.metricLabel,
      pressureKpa: display.pressureKpa,
      tone: dataTone(platform, trust, true),
      platform,
      history: series[demo.id],
      updatedAt: platform.ts,
    }
  })

  return {
    stations,
    extraStations,
    series,
    seriesPoints,
    site: payload.site,
    alarms: payload.alarms || [],
    derived: payload.derived || null,
    forecast: payload.forecast || null,
    objects: payload.objects || [],
    history: payload.history || null,
  }
}

export function levelToneFromSnapshot(payload) {
  const byMetric = new Map()
  for (const station of payload.stations || []) {
    if (!byMetric.has(station.metric)) byMetric.set(station.metric, station)
  }
  return byMetric.get('water_level')?.tone || 'normal'
}

function metricValue(payload, metric) {
  const station = (payload.stations || []).find((item) => item.metric === metric)
  if (!station || station.value === null || station.value === undefined) return null
  const value = Number(station.value)
  return Number.isFinite(value) ? value : null
}

export function latestLevel(payload) {
  return metricValue(payload, 'water_level')
}

export function latestTailwater(payload) {
  return metricValue(payload, 'water_level_down')
}

export function latestRain(payload) {
  return metricValue(payload, 'rainfall')
}

export function latestGate(payload) {
  return metricValue(payload, 'gate')
}

export function latestFlow(payload) {
  return metricValue(payload, 'flow')
}
