const METRIC_TO_STATION: Record<string, string> = {
    water_level: 'level',
    water_level_down: 'tailwater',
    rainfall: 'rain',
    pore_pressure: 'seep',
    displacement: 'disp',
    gate: 'gate',
}

export const TWIN_STATION_OPTIONS = [
    { id: 'level', metric: 'water_level', label: '库水位' },
    { id: 'tailwater', metric: 'water_level_down', label: '下游尾水' },
    { id: 'rain', metric: 'rainfall', label: '雨量' },
    { id: 'seep', metric: 'pore_pressure', label: '坝体渗压' },
    { id: 'disp', metric: 'displacement', label: '坝顶位移' },
    { id: 'gate', metric: 'gate', label: '闸门开度' },
]

const STATION_IDS = new Set(TWIN_STATION_OPTIONS.map((item) => item.id))
// 额外测站在三维里的 id 是 p<平台站 id>，深链接要原样传给 iframe。
const PLATFORM_STATION_ID = /^p\d+$/

/** 平台测点指标映射到三维场景测点；未映射时返回 null，不猜测位置。 */
export function twinStationIdForMetric(metric: string | null | undefined): string | null {
    if (!metric) return null
    return METRIC_TO_STATION[metric] ?? null
}

export function normalizeTwinStation(value: string | null | undefined): string | null {
    if (!value) return null
    if (STATION_IDS.has(value)) return value
    if (PLATFORM_STATION_ID.test(value)) return value
    return twinStationIdForMetric(value)
}

export function twinStationLabel(value: string | null | undefined): string {
    const id = normalizeTwinStation(value)
    if (id && PLATFORM_STATION_ID.test(id)) return '平台测点'
    return TWIN_STATION_OPTIONS.find((item) => item.id === id)?.label ?? '未映射测点'
}
