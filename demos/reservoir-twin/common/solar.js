// 本地太阳模型，无网络/Vue 依赖。NOAA Solar Calculator 常用 Julian-century 近似：
// https://gml.noaa.gov/grad/solcalc/calcdetails.html
// 返回太阳中心的几何高度角（不含大气折射、地形遮挡），用于可视化而非测量。
export const DAY_MS = 86400000
export const SOLAR_UPDATE_MS = 250
export const DEMO_RATE = 600 // 1 实际秒 = 10 演示分钟；24h = 144 实际秒
const RAD = Math.PI / 180
const mod = (value, base) => ((value % base) + base) % base
const inRange = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
const validCoordinates = (value) => inRange(value?.lat, -90, 90) && inRange(value?.lon, -180, 180)
const formatters = new Map()
function formatter(timezone) {
    if (!formatters.has(timezone)) {
        formatters.set(timezone, new Intl.DateTimeFormat('en-GB', {
            timeZone: timezone, calendar: 'gregory', numberingSystem: 'latn',
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
        }))
    }
    return formatters.get(timezone)
}
function requireTimezone(timezone) {
    if (typeof timezone !== 'string' || !timezone.trim()) throw new RangeError('需配置明确的 IANA timezone')
    formatter(timezone).format(0)
    return timezone
}
function requireTimestamp(timestamp) {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || !Number.isFinite(new Date(timestamp).getTime())) {
        throw new RangeError('timestamp 必须为有效 Unix 毫秒')
    }
}

// 真实坐标有效（包括 0）时必须使用真实坐标和时区；缺坐标时只接受显式演示配置。
export function resolveSolarSite(site) {
    const isDemo = !validCoordinates(site?.coordinates)
    const source = isDemo ? site?.solarFallback : site
    if (!validCoordinates(source?.coordinates)) throw new RangeError('需配置站址坐标或明确的 solarFallback 演示地点')
    const timezone = requireTimezone(source.timezone)
    const { lat, lon } = source.coordinates
    const northOffsetDeg = site.northOffsetDeg ?? 0
    if (!inRange(northOffsetDeg, -360, 360)) throw new RangeError('northOffsetDeg 必须为 -360..360 度')
    const name = source.name || (isDemo ? '演示地点' : '站址')
    return {
        lat, lon, timezone, northOffsetDeg, isDemo,
        locationLabel: `${isDemo ? '演示地点 · ' : ''}${name}（纬度 ${lat}°，经度 ${lon}° · ${timezone}）`,
    }
}

export function zonedParts(timestamp, timezone) {
    requireTimestamp(timestamp)
    const parts = Object.fromEntries(formatter(requireTimezone(timezone)).formatToParts(timestamp)
        .filter(({ type }) => type !== 'literal').map(({ type, value }) => [type, Number(value)]))
    const pad = (value) => String(value).padStart(2, '0')
    return {
        year: parts.year, month: parts.month, day: parts.day,
        hour: parts.hour, minute: parts.minute, second: parts.second,
        dateLabel: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
        timeLabel: `${pad(parts.hour)}:${pad(parts.minute)}`,
    }
}
const asUTC = ({ year, month, day, hour = 0, minute = 0, second = 0 }) => {
    const date = new Date(0)
    date.setUTCFullYear(year, month - 1, day)
    date.setUTCHours(hour, minute, second, 0)
    return date.getTime()
}

// 将当前站址日期的 0..1439 分钟转为 Unix 毫秒，无浏览器本地时区假设。
// DST compatible 策略：回拨重叠取较早一次；跳时缺口按缺口长度向后顺延。
export function timestampAtMinute(timestamp, minute, timezone) {
    if (!inRange(minute, 0, 1439)) throw new RangeError('minute 必须为 0..1439')
    const date = zonedParts(timestamp, timezone)
    const target = asUTC({ ...date, hour: Math.floor(minute / 60), minute: Math.floor(minute) % 60, second: 0 })
    // 收集目标前后时区偏移，覆盖 DST、半小时切换及国际日期变更线的整日跳跃。
    const offsets = new Set()
    for (let hours = -48; hours <= 48; hours += 6) {
        const sample = target + hours * 3600000
        offsets.add(asUTC(zonedParts(sample, timezone)) - sample)
    }
    const candidates = [...offsets].map((offset) => {
        const instant = target - offset
        return { instant, local: asUTC(zonedParts(instant, timezone)) }
    })
    const exact = candidates.filter(({ local }) => local === target).sort((a, b) => a.instant - b.instant)
    if (exact.length) return exact[0].instant
    const after = candidates.filter(({ local }) => local > target).sort((a, b) => a.local - b.local)
    if (!after.length) throw new RangeError('无法解析该站址日期与时间')
    return after[0].instant
}

export function solarPosition(timestamp, lat, lon) {
    requireTimestamp(timestamp)
    if (!validCoordinates({ lat, lon })) throw new RangeError('太阳计算需有效经纬度')
    const t = (timestamp / DAY_MS + 2440587.5 - 2451545) / 36525
    const meanLongitude = mod(280.46646 + t * (36000.76983 + t * 0.0003032), 360)
    const anomaly = (357.52911 + t * (35999.05029 - 0.0001537 * t)) * RAD
    const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)
    const center = Math.sin(anomaly) * (1.914602 - t * (0.004817 + 0.000014 * t))
        + Math.sin(2 * anomaly) * (0.019993 - 0.000101 * t) + Math.sin(3 * anomaly) * 0.000289
    const omega = (125.04 - 1934.136 * t) * RAD
    const longitude = (meanLongitude + center - 0.00569 - 0.00478 * Math.sin(omega)) * RAD
    const obliquity = (23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60
        + 0.00256 * Math.cos(omega)) * RAD
    const declination = Math.asin(Math.sin(obliquity) * Math.sin(longitude))
    const y = Math.tan(obliquity / 2) ** 2
    const l = meanLongitude * RAD
    const equationMinutes = 4 / RAD * (y * Math.sin(2 * l) - 2 * eccentricity * Math.sin(anomaly)
        + 4 * eccentricity * y * Math.sin(anomaly) * Math.cos(2 * l)
        - 0.5 * y * y * Math.sin(4 * l) - 1.25 * eccentricity ** 2 * Math.sin(2 * anomaly))
    const hourAngle = (mod(mod(timestamp, DAY_MS) / 60000 + equationMinutes + 4 * lon, 1440) / 4 - 180) * RAD
    const latitude = lat * RAD
    const east = -Math.cos(declination) * Math.sin(hourAngle)
    const north = Math.cos(latitude) * Math.sin(declination) - Math.sin(latitude) * Math.cos(declination) * Math.cos(hourAngle)
    const up = Math.sin(latitude) * Math.sin(declination) + Math.cos(latitude) * Math.cos(declination) * Math.cos(hourAngle)
    return {
        solarElevation: Math.atan2(up, Math.hypot(east, north)) / RAD,
        solarAzimuth: mod(Math.atan2(east, north) / RAD, 360),
        morning: hourAngle < 0,
    }
}

const smooth = (min, max, value) => {
    const t = Math.max(0, Math.min(1, (value - min) / (max - min)))
    return t * t * (3 - 2 * t)
}
export function daylightAt(timestamp, location) {
    const { solarElevation, solarAzimuth, morning } = solarPosition(timestamp, location.lat, location.lon)
    const elevation = solarElevation * RAD
    const bearing = (solarAzimuth + location.northOffsetDeg) * RAD
    const daylightFactor = smooth(-0.833, 6, solarElevation)
    const nightFactor = 1 - smooth(-18, -6, solarElevation)
    const local = zonedParts(timestamp, location.timezone)
    return {
        solarElevation, solarAzimuth,
        // 指向太阳的单位向量。默认 +X 东、+Y 上、+Z 南（北为 -Z）。
        // northOffsetDeg：模型北向从 -Z 向 +X 旋转的角度；仅旋转向量，不改地理方位角。
        sunDirection: [Math.cos(elevation) * Math.sin(bearing), Math.sin(elevation), -Math.cos(elevation) * Math.cos(bearing)],
        daylightFactor, twilight: Math.max(0, 1 - daylightFactor - nightFactor), nightFactor,
        timestamp, dateLabel: local.dateLabel, timeLabel: local.timeLabel,
        phaseLabel: solarElevation >= 6 ? '白昼' : solarElevation >= -0.833 ? (morning ? '日出' : '日落')
            : solarElevation >= -18 ? (morning ? '晨光' : '暮光') : '夜晚',
        locationLabel: location.locationLabel, isDemo: location.isDemo,
    }
}

// 可注入 epoch 时钟、单调 elapsed 时钟与调度器；weather.isDay 不参与此模型。
// playing 仅表示加速播放；live 模式仍每 250ms 跟随当前站址时间。
// 加速按真实 elapsed 推进，累计 24 小时后暂停（DST 日可为 23/25h，日期正常跨越）。
export function createDaylightController(site, options = {}) {
    const location = resolveSolarSite(site)
    const now = options.now ?? Date.now
    const elapsedNow = options.elapsedNow ?? (() => globalThis.performance?.now() ?? Date.now())
    const schedule = options.setTimeout ?? globalThis.setTimeout
    const unschedule = options.clearTimeout ?? globalThis.clearTimeout
    const onChange = options.onChange ?? (() => {})
    let timestamp = now()
    let timeMode = 'live'
    let playing = false
    let remaining = DAY_MS
    let lastElapsed = elapsedNow()
    let timer = null
    let disposed = false
    const snapshot = () => {
        const daylight = daylightAt(timestamp, location)
        const local = zonedParts(timestamp, location.timezone)
        return {
            daylight, timestamp, timeMode, playing, minute: local.hour * 60 + local.minute,
            dateLabel: daylight.dateLabel, timeLabel: daylight.timeLabel, locationLabel: daylight.locationLabel,
        }
    }
    function sample() {
        if (timeMode === 'live') timestamp = now()
        else if (playing) {
            const current = elapsedNow()
            const delta = Math.min(remaining, Math.max(0, current - lastElapsed) * DEMO_RATE)
            timestamp += delta
            remaining -= delta
            lastElapsed = current
            if (remaining <= 0) playing = false
        }
    }
    function publish() {
        if (timer !== null) unschedule(timer)
        timer = null
        onChange(snapshot())
        if (!disposed && (timeMode === 'live' || playing)) {
            timer = schedule(() => { timer = null; if (!disposed) { sample(); publish() } }, SOLAR_UPDATE_MS)
        }
    }
    function setMinute(value) {
        if (disposed) return
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError('minute 必须为有限数值')
        sample()
        timestamp = timestampAtMinute(timestamp, Math.max(0, Math.min(1439, Math.floor(value))), location.timezone)
        timeMode = 'manual'; playing = false; remaining = DAY_MS
        publish()
    }
    function setPlaying(value) {
        if (disposed) return
        if (typeof value !== 'boolean') throw new TypeError('playing 必须为 boolean')
        sample()
        timeMode = 'manual'
        if (value && remaining <= 0) remaining = DAY_MS
        playing = value
        lastElapsed = elapsedNow()
        publish()
    }
    function setLive() {
        if (disposed) return
        timeMode = 'live'; playing = false; remaining = DAY_MS
        sample(); publish()
    }
    // 供平台时间轴使用：把场景钉在某一时刻（含日期），用于历史/预报帧的连续光照。
    function setTimestamp(value) {
        if (disposed) return
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError('timestamp 必须为有限数值')
        timeMode = 'manual'; playing = false; remaining = DAY_MS
        timestamp = value
        publish()
    }
    function advanceDay() {
        if (disposed) return
        sample()
        timeMode = 'manual'; playing = true; remaining = DAY_MS; lastElapsed = elapsedNow()
        publish()
    }
    function dispose() {
        disposed = true
        if (timer !== null) unschedule(timer)
        timer = null
    }
    publish()
    return { getSnapshot: snapshot, setMinute, setPlaying, setLive, setTimestamp, advanceDay, dispose }
}
