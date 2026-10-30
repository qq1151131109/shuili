// 与 Vue、测站和情景计算无依赖；所有降水仅用于环境渲染。
export const WEATHER_REFRESH_MS = 15 * 60 * 1000
export const WEATHER_MAX_AGE_MS = 30 * 60 * 1000
export const WEATHER_TIMEOUT_MS = 12 * 1000
export const WEATHER_FIELDS = ['weather_code', 'is_day', 'cloud_cover', 'rain', 'snowfall', 'wind_speed_10m', 'temperature_2m']
export const WEATHER_CONDITIONS = [
    { value: 'clear', label: '晴天' }, { value: 'cloudy', label: '阴天' },
    { value: 'rain', label: '雨' }, { value: 'snow', label: '雪' },
]
const labels = Object.fromEntries(WEATHER_CONDITIONS.map(({ value, label }) => [value, label]))
/** 摘要只认条件枚举，不读可能带"白天/夜晚"的 source label。 */
export function weatherConditionLabel(condition) {
    return labels[condition] || '天气未知'
}
const snowCodes = new Set([71, 73, 75, 77, 85, 86])
const rainCodes = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99])
const codes = new Set([0, 1, 2, 3, 45, 48, ...snowCodes, ...rainCodes])
const units = { weather_code: 'wmo code', is_day: '', cloud_cover: '%', rain: 'mm', snowfall: 'cm', wind_speed_10m: 'm/s', temperature_2m: '°C' }

export class WeatherError extends Error {
    constructor(code, message) { super(message); this.name = 'WeatherError'; this.code = code }
}
function invalid(message) { throw new WeatherError('invalid', message) }
function inRange(value, min, max) { return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max }

export function getFollowAvailability(site, options = {}) {
    const coordinates = site?.coordinates
    if (!inRange(coordinates?.lat, -90, 90) || !inRange(coordinates?.lon, -180, 180)) {
        return { canFollow: false, reason: '需配置站址经纬度（coordinates.lat / lon），当前未接入实时天气。' }
    }
    try { new Intl.DateTimeFormat('zh-CN', { timeZone: site.timezone }).format(0) }
    catch { return { canFollow: false, reason: '需配置有效的站址 timezone。' } }
    if (typeof site.timezone !== 'string' || !site.timezone.trim()) return { canFollow: false, reason: '需配置有效的站址 timezone。' }
    const config = site.weather
    if (config?.enabled !== true) return { canFollow: false, reason: '实时天气未启用，请配置并启用站址天气数据源。' }
    if (config.provider === 'open-meteo') {
        // 平台内嵌模式受 CSP connect-src 'self' 限制，直连外网必然被拦截且不可离线交付；
        // 只有独立 demo 部署才允许开发评估用途的直连。
        if (options.disallowDirectProvider) return { canFollow: false, reason: '平台模式不允许直连外部天气源，请配置站内天气代理。' }
        if (config.openMeteoNonCommercial !== true) return { canFollow: false, reason: 'Open-Meteo 免费接口仅限非商用开发评估，需明确确认使用条件；商用请配置代理服务。' }
    } else if (config.provider === 'proxy') {
        // 不接受带查询参数、用户名、密码或片段的地址，避免浏览器配置里夹带 API key。
        const endpoint = config.proxyUrl
        if (typeof endpoint !== 'string' || !endpoint || endpoint !== endpoint.trim() || /[?#\\\s]/.test(endpoint)) {
            return { canFollow: false, reason: '需配置无密钥、无查询参数的后端 proxyUrl；密钥仅保存在服务端。' }
        }
        try {
            const url = new URL(endpoint, 'https://weather.invalid')
            if ((!endpoint.startsWith('/') && !endpoint.startsWith('https://')) || url.protocol !== 'https:' || endpoint.startsWith('//') || url.username || url.password) throw new Error()
        } catch { return { canFollow: false, reason: 'proxyUrl 必须为本站绝对路径或 HTTPS 后端地址。' } }
    } else return { canFollow: false, reason: '需配置天气 provider：open-meteo 或 proxy。' }
    return { canFollow: true, reason: '' }
}

export function weatherSourceLabel(site) {
    return site?.weather?.provider === 'open-meteo'
        ? 'Open-Meteo · 非商用开发评估'
        : (site?.weather?.proxySourceLabel || '站址天气服务')
}

export function buildWeatherRequest(site) {
    const availability = getFollowAvailability(site)
    if (!availability.canFollow) throw new WeatherError('configuration', availability.reason)
    const query = new URLSearchParams({
        latitude: String(site.coordinates.lat), longitude: String(site.coordinates.lon),
        timezone: site.timezone, current: WEATHER_FIELDS.join(','),
        wind_speed_unit: 'ms', temperature_unit: 'celsius', precipitation_unit: 'mm', timeformat: 'unixtime',
    })
    const endpoint = site.weather.provider === 'open-meteo' ? 'https://api.open-meteo.com/v1/forecast' : site.weather.proxyUrl
    return `${endpoint}?${query}`
}

// 只接受 Unix 秒或带 Z/显式偏移的 ISO 时间，不猜测缺时区的本地时间。
export function parseObservationTime(value) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 1e11) return value * 1000
    if (typeof value !== 'string') invalid('天气观测时间缺失或无效。')
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(value)
    if (!match) invalid('天气观测时间必须包含明确时区。')
    const [, year, month, day, hour, minute, second = '0', , zone] = match
    const days = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate()
    if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > days || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) invalid('天气观测时间无效。')
    if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) invalid('天气时区偏移无效。')
    const timestamp = Date.parse(value)
    if (!Number.isFinite(timestamp) || timestamp <= 0) invalid('天气观测时间无效。')
    return timestamp
}

export function observationStatus(observedAt, now = Date.now()) {
    let timestamp
    try { timestamp = parseObservationTime(observedAt) } catch { return 'invalid' }
    if (!Number.isFinite(now)) return 'invalid'
    if (timestamp > now) return 'future'
    return now - timestamp >= WEATHER_MAX_AGE_MS ? 'stale' : 'fresh'
}

export function createManualWeather(patch = {}, previous = null) {
    const condition = patch.condition ?? previous?.condition ?? 'clear'
    const isDay = patch.isDay ?? previous?.isDay ?? true
    if (!Object.hasOwn(labels, condition) || typeof isDay !== 'boolean') invalid('手动天气或昼夜参数无效。')
    return {
        condition, isDay, cloudCover: condition === 'clear' ? 12 : condition === 'cloudy' ? 90 : 100,
        windSpeed: 2, temperature: null, intensity: condition === 'rain' ? 0.55 : condition === 'snow' ? 0.45 : 0,
        source: 'manual', label: `${labels[condition]} · ${isDay ? '白天' : '夜晚'}`,
        observedAt: null, status: 'manual',
    }
}

export function normalizeWeather(payload, now = Date.now()) {
    const current = payload?.current
    if (!current || typeof current !== 'object' || Array.isArray(current)) invalid('天气响应缺少 current。')
    const ranges = { cloud_cover: [0, 100], rain: [0, 500], snowfall: [0, 500], wind_speed_10m: [0, 150], temperature_2m: [-100, 70] }
    if (!Number.isInteger(current.weather_code) || !codes.has(current.weather_code)) invalid('天气 weather_code 不是受支持的 WMO 代码。')
    if (current.is_day !== 0 && current.is_day !== 1) invalid('天气 is_day 必须为 0 或 1。')
    for (const [field, [min, max]] of Object.entries(ranges)) {
        if (!inRange(current[field], min, max)) invalid(`天气 ${field} 缺失、非数值或超出 ${min}..${max}。`)
    }
    // 单位不能猜测。代理服务也必须返回 current_units，与请求约定保持一致。
    for (const [field, unit] of Object.entries(units)) {
        if (payload.current_units?.[field] !== unit) invalid(`天气 ${field} 单位无效，期望 ${unit || '无单位'}。`)
    }
    if (typeof current.time === 'number' && payload.current_units?.time !== 'unixtime') invalid('天气 time 单位必须为 unixtime。')
    const observedAt = new Date(parseObservationTime(current.time)).toISOString()
    const freshness = observationStatus(observedAt, now)
    if (freshness !== 'fresh') throw new WeatherError(freshness, freshness === 'future' ? '天气观测时间位于未来，未应用。' : '天气观测数据已过期，未应用。')
    const condition = current.snowfall > 0 || snowCodes.has(current.weather_code) ? 'snow'
        : current.rain > 0 || rainCodes.has(current.weather_code) ? 'rain'
            : [2, 3, 45, 48].includes(current.weather_code) || current.cloud_cover >= 50 ? 'cloudy' : 'clear'
    // rain(mm) / snowfall(cm) 为环境降水量，不向模拟雨量站写入。
    const intensity = condition === 'rain' ? Math.min(1, Math.max(0.15, current.rain / 10))
        : condition === 'snow' ? Math.min(1, Math.max(0.15, current.snowfall / 2)) : 0
    return {
        condition, isDay: current.is_day === 1, cloudCover: current.cloud_cover,
        windSpeed: current.wind_speed_10m, temperature: current.temperature_2m, intensity,
        source: 'live', label: `${labels[condition]} · ${current.is_day ? '白天' : '夜晚'}`,
        observedAt, status: 'fresh',
    }
}

export async function fetchWeather(site, { signal, fetchImpl = globalThis.fetch, now = Date.now } = {}) {
    if (typeof fetchImpl !== 'function') throw new WeatherError('network', '当前环境无法请求天气。')
    const url = buildWeatherRequest(site)
    const response = await fetchImpl(url, { signal, credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json' } })
    if (!response?.ok) throw new WeatherError('network', `天气服务请求失败（${response?.status ?? '无响应'}）。`)
    return { ...normalizeWeather(await response.json(), now()), sourceLabel: weatherSourceLabel(site) }
}

// 可注入时钟、调度器和 fetch，在无 Vue/无网络的 Node 中验证完整生命周期。
// 创建 controller 不发请求；只有 setMode('live') 明确授权后才会请求和定时刷新。
export function createWeatherController(site, options = {}) {
    const now = options.now || Date.now
    const schedule = options.setTimeout || globalThis.setTimeout
    const unschedule = options.clearTimeout || globalThis.clearTimeout
    const onChange = options.onChange || (() => {})
    // disallowDirectProvider 可为 boolean 或 getter：平台模式由 ros:auth 异步置位，
    // availability 需要每次动态求值，不能在创建时固化。
    const directBlocked = () => (typeof options.disallowDirectProvider === 'function'
        ? Boolean(options.disallowDirectProvider())
        : Boolean(options.disallowDirectProvider))
    const availability = () => getFollowAvailability(site, { disallowDirectProvider: directBlocked() })
    const initialAvailability = availability()
    let manual = createManualWeather()
    let state = { weather: manual, mode: 'manual', status: 'manual', statusText: initialAvailability.canFollow ? '手动演示 · 点击跟随天气后才会联网' : initialAvailability.reason, error: '', canFollow: initialAvailability.canFollow, sourceLabel: '手动演示' }
    let disposed = false
    let generation = 0
    let pending = null
    let requestController = null
    let timeoutTimer = null
    let refreshTimer = null
    let expiryTimer = null
    const snapshot = () => ({ ...state, weather: { ...state.weather } })
    const publish = (patch) => {
        if (disposed) return
        state = { ...state, ...patch }
        onChange(snapshot())
    }
    function clearTimer(timer) { if (timer !== null) unschedule(timer) }
    function stopRequest() {
        generation += 1
        requestController?.abort()
        requestController = null
        clearTimer(timeoutTimer)
        timeoutTimer = null
        pending = null
    }
    function clearScheduling() {
        clearTimer(refreshTimer); clearTimer(expiryTimer)
        refreshTimer = null; expiryTimer = null
    }
    function expire() {
        if (disposed || state.mode !== 'live' || state.weather.source !== 'live') return
        if (observationStatus(state.weather.observedAt, now()) !== 'fresh') {
            publish({ weather: { ...state.weather, status: 'stale' }, status: 'stale', statusText: '天气数据已过期 · 保留上次环境，等待新鲜数据' })
        } else armExpiry()
    }
    function armExpiry() {
        clearTimer(expiryTimer)
        if (state.weather.source !== 'live') return
        const delay = Math.max(1, parseObservationTime(state.weather.observedAt) + WEATHER_MAX_AGE_MS - now())
        expiryTimer = schedule(expire, delay)
    }
    function armRefresh() {
        clearTimer(refreshTimer)
        if (disposed || state.mode !== 'live') return
        refreshTimer = schedule(() => { refreshTimer = null; refresh() }, WEATHER_REFRESH_MS)
    }
    function refresh() {
        if (disposed || state.mode !== 'live' || !availability().canFollow) return Promise.resolve(null)
        if (pending) return pending
        const token = ++generation
        const controller = new AbortController()
        requestController = controller
        publish({ status: 'loading', statusText: '天气更新中 · 仅在校验通过后跟随', error: '' })
        // Promise.race 保证即使底层 fetch 忽略 abort，超时/切换也不会挂住调用者。
        const abortPromise = new Promise((_, reject) => {
            controller.signal.addEventListener('abort', () => reject(new WeatherError('aborted', '天气请求已中止。')), { once: true })
        })
        const timeoutPromise = new Promise((_, reject) => {
            timeoutTimer = schedule(() => {
                reject(new WeatherError('timeout', '天气请求超时。'))
                controller.abort()
            }, WEATHER_TIMEOUT_MS)
        })
        pending = Promise.race([fetchWeather(site, { signal: controller.signal, fetchImpl: options.fetchImpl, now }), timeoutPromise, abortPromise])
            .then((weather) => {
                if (disposed || token !== generation || state.mode !== 'live') return null
                // 防止代理缓存倒退，也防止相同时间戳的重复响应改变场景。
                if (state.weather.source === 'live' && parseObservationTime(weather.observedAt) <= parseObservationTime(state.weather.observedAt)) {
                    const fresh = observationStatus(state.weather.observedAt, now()) === 'fresh' && state.weather.status === 'fresh'
                    publish({ status: fresh ? 'fresh' : 'stale', statusText: fresh ? '实时天气 · 观测时间未更新，保留上次数据' : '观测时间未更新 · 保留上次环境并标记过期', weather: { ...state.weather, status: fresh ? 'fresh' : 'stale' } })
                    return null
                }
                publish({ weather, status: 'fresh', statusText: '实时天气 · 每 15 分钟刷新', error: '', sourceLabel: weatherSourceLabel(site) })
                armExpiry()
                return weather
            })
            .catch((error) => {
                if (disposed || token !== generation || state.mode !== 'live') return null
                const message = error instanceof WeatherError ? error.message : error?.name === 'AbortError' ? '天气请求已中止。' : '天气网络异常或响应不可用。'
                publish({ weather: { ...state.weather, status: 'stale' }, status: 'stale', statusText: '天气更新失败 · 保留上次环境，已标记过期', error: message })
                return null
            })
            .finally(() => {
                if (token !== generation) return
                clearTimer(timeoutTimer)
                timeoutTimer = null; pending = null; requestController = null
                armRefresh()
            })
        return pending
    }
    function setMode(mode) {
        if (disposed || !['manual', 'live'].includes(mode)) return Promise.resolve(null)
        if (mode === 'live') {
            const current = availability()
            if (!current.canFollow) { publish({ error: current.reason, statusText: current.reason }); return Promise.resolve(null) }
            if (state.mode === 'live') return pending || Promise.resolve(null)
            publish({ mode: 'live' })
            return refresh()
        }
        stopRequest(); clearScheduling()
        publish({ mode: 'manual', weather: manual, status: 'manual', error: '', sourceLabel: '手动演示', statusText: availability().canFollow ? '手动演示 · 已停止跟随天气' : availability().reason })
        return Promise.resolve(null)
    }
    function setManual(patch) {
        if (disposed) return
        // 在中止请求之前校验，非法输入不会影响当前模式。
        const next = createManualWeather(patch, state.weather)
        manual = next
        setMode('manual')
    }
    function dispose() {
        if (disposed) return
        disposed = true
        stopRequest(); clearScheduling()
    }
    return { getSnapshot: snapshot, refresh, setManual, setMode, dispose }
}
