/**
 * 平台快照回放：把 /api/twin/snapshot 的 series 转成按时间对齐的水位/尾水帧。
 * 只使用平台实际返回的点，不插值、不补造缺测时刻。
 */

function numeric(value) {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
}

function seriesFor(snapshot, metric) {
    const station = (snapshot.stations || []).find((item) => item.metric === metric)
    return (station?.series || []).filter((point) => point && point.ts && numeric(point.value) !== null)
}

export function buildReplayFrames(snapshot) {
    if (!snapshot) return []
    const water = seriesFor(snapshot, 'water_level')
    const tailwater = seriesFor(snapshot, 'water_level_down')
    const tailByTime = new Map(tailwater.map((point) => [point.ts, numeric(point.value)]))
    const source = water.length ? water : tailwater
    const frames = source.map((point) => ({
        ts: point.ts,
        level: water.length ? numeric(point.value) : null,
        tailwater: tailByTime.get(point.ts) ?? null,
    }))
    frames.sort((a, b) => String(a.ts).localeCompare(String(b.ts)))
    let lastTail = null
    for (const frame of frames) {
        if (frame.tailwater === null) frame.tailwater = lastTail
        else lastTail = frame.tailwater
    }
    return frames
}

export function formatFrameTime(ts) {
    if (!ts) return '暂无时间'
    const text = String(ts)
    const index = text.indexOf('T')
    if (index >= 0) return text.slice(5, 16).replace('T', ' ')
    return text.slice(0, 16)
}

export function frameSpanLabel(frames) {
    if (!frames.length) return '暂无回放数据'
    const first = new Date(frames[0].ts).getTime()
    const last = new Date(frames[frames.length - 1].ts).getTime()
    if (!Number.isFinite(first) || !Number.isFinite(last) || last <= first) return `${frames.length} 个快照`
    const hours = (last - first) / 3600000
    return `${frames.length} 个快照 · ${hours >= 23.5 ? '24 小时' : `${hours.toFixed(1)} 小时`}`
}

export function toneForLevel(level, floodLimit) {
    if (!Number.isFinite(level) || !Number.isFinite(floodLimit)) return 'normal'
    if (level >= floodLimit) return 'danger'
    if (level >= floodLimit - 0.5) return 'warn'
    return 'normal'
}

export function trendOf(frames, index) {
    const current = frames[index]
    const previous = frames[index - 1]
    if (!current || !previous || current.level === null || previous.level === null) return 'steady'
    const delta = current.level - previous.level
    if (Math.abs(delta) < 0.005) return 'steady'
    return delta > 0 ? 'rising' : 'falling'
}
