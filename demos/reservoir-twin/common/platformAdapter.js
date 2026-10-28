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
 * 把平台上下文/快照合并进演示测点。
 * @param {object} payload /api/twin/context 或 /api/twin/snapshot 响应
 * @param {Array} demoStations buildStationReadings 生成的本地测点
 * @returns {{stations: Array, series: Object, seriesPoints: Object, site: object, alarms: Array}}
 */
export function mergeSnapshot(payload, demoStations) {
  const byMetric = new Map()
  for (const platformStation of payload.stations || []) {
    const id = METRIC_TO_STATION[platformStation.metric]
    if (!id || byMetric.has(id)) continue
    byMetric.set(id, platformStation)
  }

  const series = {}
  const seriesPoints = {}
  const stations = demoStations.map((demo) => {
    const platform = byMetric.get(demo.id)
    if (!platform || platform.value === null || platform.value === undefined) {
      return { ...demo, simulated: true, source: '示意（平台暂无数据）' }
    }
    const decimals = platform.decimals ?? demo.decimals
    const value = Number(platform.value)
    const trust = staleness(platform)
    seriesPoints[demo.id] = platform.series || []
    series[demo.id] = (platform.series || []).map((point) => point.value)
    return {
      ...demo,
      simulated: false,
      source: sourceText(platform, trust),
      stale: trust.stale,
      dataAgeMinutes: Number.isFinite(trust.age) ? trust.age : null,
      qualityNote: platform.quality_note || '',
      value,
      text: value.toFixed(decimals),
      tone: platform.tone || 'normal',
      platform,
      history: series[demo.id],
      updatedAt: platform.ts,
    }
  })

  return {
    stations,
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
