/**
 * 平台时间轴：把 /api/twin/context 的历史过程线和最近一次预报拼成一条连续帧序列。
 *
 * 约定：
 * - 历史帧只使用平台实际返回的有效点，不插值、不补造缺测时刻。
 * - 预报帧来自 ForecastRun.predicted 留痕，逐点对齐，不改写数值。
 * - 时间戳按业务时区（Asia/Shanghai）解释，避免浏览器时区把太阳时间带偏。
 */

export const METRIC_TO_FRAME = {
    water_level: 'level',
    water_level_down: 'tailwater',
    rainfall: 'rain',
    gate: 'gate',
    pore_pressure: 'seep',
    displacement: 'disp',
}

const BUSINESS_OFFSET = '+08:00'

/** 解析平台时间戳：带时区的按原样，不带时区的按业务时区 +08:00 解释；已是毫秒时间戳的直接返回。 */
export function parseTs(ts) {
    if (typeof ts === 'number') return Number.isFinite(ts) ? ts : Number.NaN
    if (!ts) return Number.NaN
    const text = String(ts)
    const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(text)
    return Date.parse(hasZone ? text : `${text}${BUSINESS_OFFSET}`)
}

export function formatFrameTime(ts) {
    if (!ts) return '暂无时间'
    const text = String(ts)
    const index = text.indexOf('T')
    if (index >= 0) return text.slice(5, 16).replace('T', ' ')
    return text.slice(0, 16)
}

export function toneForLevel(level, floodLimit) {
    if (!Number.isFinite(level) || !Number.isFinite(floodLimit)) return 'normal'
    if (level >= floodLimit) return 'danger'
    if (level >= floodLimit - 0.5) return 'warn'
    return 'normal'
}

export function trendOf(frames, index, key = 'level') {
    const current = frames[index]
    const previous = frames[index - 1]
    if (!current || !previous) return 'steady'
    const a = current[key]
    const b = previous[key]
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 'steady'
    const delta = a - b
    if (Math.abs(delta) < 0.005) return 'steady'
    return delta > 0 ? 'rising' : 'falling'
}

export function frameModeLabel(frame, nowIndex) {
    if (!frame) return '无数据'
    if (frame.source === 'forecast') return '预报'
    const index = Number(frame.index)
    if (Number.isFinite(index)) {
        if (index === nowIndex) return '实时'
        if (index < nowIndex) return '历史'
    }
    return '实时'
}

export function frameSpanLabel(frames, nowIndex) {
    if (!frames.length) return '暂无时间轴数据'
    const first = parseTs(frames[0].ts)
    const last = parseTs(frames[frames.length - 1].ts)
    if (!Number.isFinite(first) || !Number.isFinite(last) || last <= first) return `${frames.length} 帧`
    const hours = (last - first) / 3600000
    const span = hours >= 47.5 ? `${Math.round(hours / 24)} 天` : `${hours.toFixed(1)} 小时`
    const future = frames.length - 1 - nowIndex
    const parts = [`${span} · ${frames.length} 帧`]
    if (future > 0) parts.push(`其中预报 ${future} 帧`)
    return parts.join(' · ')
}

/**
 * 生成时间轴帧序列。
 * @param {object} context /api/twin/context 响应
 * @returns {{frames: Array, nowIndex: number, historyCount: number, forecastCount: number,
 *            from: string, to: string, hasForecast: boolean, forecast: object|null}}
 */
export function buildTimeline(context) {
    const history = context?.history?.series || {}
    const byTime = new Map()
    for (const [metric, frameKey] of Object.entries(METRIC_TO_FRAME)) {
        const entry = history[metric]
        const points = entry?.points || []
        for (const point of points) {
            if (!point?.ts) continue
            const value = Number(point.value)
            if (!Number.isFinite(value)) continue
            let frame = byTime.get(point.ts)
            if (!frame) {
                frame = { ts: point.ts, source: 'history' }
                byTime.set(point.ts, frame)
            }
            frame[frameKey] = value
        }
    }
    const frames = [...byTime.values()].sort((a, b) => String(a.ts).localeCompare(String(b.ts)))
    const historyCount = frames.length
    const lastHistoryTs = frames.length ? String(frames[frames.length - 1].ts) : ''

    const forecastMeta = context?.forecast || null
    let forecastCount = 0
    if (forecastMeta?.available && Array.isArray(forecastMeta.predicted)) {
        const seen = new Set(frames.map((frame) => frame.ts))
        for (const point of forecastMeta.predicted) {
            if (!point?.ts) continue
            const level = Number(point.level)
            if (!Number.isFinite(level) || seen.has(point.ts)) continue
            // 预报段必须落在最后一次实测之后，历史里的预报点不进入未来段。
            if (lastHistoryTs && String(point.ts) <= lastHistoryTs) continue
            seen.add(point.ts)
            frames.push({ ts: point.ts, source: 'forecast', level })
            forecastCount += 1
        }
        frames.sort((a, b) => String(a.ts).localeCompare(String(b.ts)))
    }

    frames.forEach((frame, index) => { frame.index = index })
    let nowIndex = 0
    frames.forEach((frame, index) => { if (frame.source === 'history') nowIndex = index })
    return {
        frames,
        nowIndex,
        historyCount,
        forecastCount,
        from: frames[0]?.ts || '',
        to: frames[frames.length - 1]?.ts || '',
        hasForecast: forecastCount > 0,
        forecast: forecastMeta,
    }
}

/** 找到最接近给定时刻的帧索引；没有时间轴时返回 -1。 */
export function nearestFrameIndex(frames, ts) {
    if (!frames.length) return -1
    const target = parseTs(ts)
    if (!Number.isFinite(target)) return -1
    let best = 0
    let bestDelta = Infinity
    for (let i = 0; i < frames.length; i += 1) {
        const delta = Math.abs(parseTs(frames[i].ts) - target)
        if (delta < bestDelta) {
            bestDelta = delta
            best = i
        }
    }
    return best
}
