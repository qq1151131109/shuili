/**
 * 平台数据适配器：把平台 /api/twin/snapshot 映射到三维演示的测点结构。
 *
 * 设计原则：
 * - 平台模式优先；未匹配的测点继续使用本地演示值，并在 source 中明确标注“示意”。
 * - 不修改三维场景的几何与锚点；只替换读数、过程线和 tone。
 * - token 由父窗口通过 postMessage 传入，不写入 URL、不落 localStorage。
 */

const state = {
  baseUrl: '',
  token: '',
  siteId: null,
  ready: false,
  snapshot: null,
  lastError: '',
}

const METRIC_TO_STATION = {
  water_level: 'level',
  water_level_down: 'tailwater',
  rainfall: 'rain',
  pore_pressure: 'seep',
  displacement: 'disp',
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

export async function loadTwinSnapshot(points = 60) {
  if (!state.ready) throw new Error('平台未配置')
  const url = `${state.baseUrl}/api/twin/snapshot?site_id=${state.siteId}&points=${points}`
  const res = await fetch(url, { headers: { Authorization: `Bearer ${state.token}` } })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    state.lastError = `平台返回 ${res.status}${text ? `：${text.slice(0, 120)}` : ''}`
    throw new Error(state.lastError)
  }
  const data = await res.json()
  state.snapshot = data
  state.lastError = ''
  return data
}

/**
 * 把平台快照合并进演示测点。
 * @param {object} snapshot /api/twin/snapshot 响应
 * @param {Array} demoStations buildStationReadings 生成的本地测点
 * @returns {{stations: Array, series: Object, site: object, alarms: Array}}
 */
export function mergeSnapshot(snapshot, demoStations) {
  const byMetric = new Map()
  for (const platformStation of snapshot.stations || []) {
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
    seriesPoints[demo.id] = platform.series || []
    series[demo.id] = (platform.series || []).map((point) => point.value)
    return {
      ...demo,
      simulated: false,
      source: platform.source || '平台实时',
      value,
      text: value.toFixed(decimals),
      tone: platform.tone || 'normal',
      platform,
      history: series[demo.id],
      updatedAt: platform.ts,
    }
  })

  return { stations, series, seriesPoints, site: snapshot.site, alarms: snapshot.alarms || [] }
}

export function levelToneFromSnapshot(snapshot) {
  const byMetric = new Map()
  for (const station of snapshot.stations || []) {
    if (!byMetric.has(station.metric)) byMetric.set(station.metric, station)
  }
  return byMetric.get('water_level')?.tone || 'normal'
}

function metricValue(snapshot, metric) {
  const station = (snapshot.stations || []).find((item) => item.metric === metric)
  if (!station || station.value === null || station.value === undefined) return null
  const value = Number(station.value)
  return Number.isFinite(value) ? value : null
}

export function latestLevel(snapshot) {
  return metricValue(snapshot, 'water_level')
}

export function latestTailwater(snapshot) {
  return metricValue(snapshot, 'water_level_down')
}

export function latestRain(snapshot) {
  return metricValue(snapshot, 'rainfall')
}
