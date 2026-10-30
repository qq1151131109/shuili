// 独立运行：node checks/weather.mjs；不依赖 package.json、Vue、真实网络或服务器。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const load = async (path) => import(`data:text/javascript;base64,${Buffer.from(await readFile(new URL(path, import.meta.url), 'utf8')).toString('base64')}`)
const { SITE_CONFIG } = await load('../data/site.js')
const {
    WEATHER_REFRESH_MS, WEATHER_MAX_AGE_MS, WEATHER_TIMEOUT_MS,
    createManualWeather, getFollowAvailability, buildWeatherRequest,
    normalizeWeather, observationStatus, parseObservationTime, createWeatherController,
} = await load('../data/weather.js')
const start = Date.parse('2026-10-23T08:00:00Z')
const site = { ...SITE_CONFIG, coordinates: { lat: 0, lon: 0 }, weather: { enabled: true, provider: 'open-meteo', openMeteoNonCommercial: true } }
const payload = (time = start) => ({
    current: { time: time / 1000, weather_code: 0, is_day: 1, cloud_cover: 12, rain: 0, snowfall: 0, wind_speed_10m: 0, temperature_2m: 0 },
    current_units: { time: 'unixtime', weather_code: 'wmo code', is_day: '', cloud_cover: '%', rain: 'mm', snowfall: 'cm', wind_speed_10m: 'm/s', temperature_2m: '°C' },
})
const response = (data) => ({ ok: true, json: async () => data })

assert.deepEqual(SITE_CONFIG.coordinates, { lat: null, lon: null })
assert.deepEqual(SITE_CONFIG.cameras, [])
assert.equal(SITE_CONFIG.timezone, 'Asia/Shanghai')
assert.equal(SITE_CONFIG.weather.enabled, false)
assert.equal(getFollowAvailability(SITE_CONFIG).canFollow, false)
assert.match(getFollowAvailability(SITE_CONFIG).reason, /配置站址/)
assert.equal(getFollowAvailability(site).canFollow, true, '零经纬度有效')
for (const [lat, lon] of [[null, 0], [0, null], ['', 0], ['0', 0], [91, 0], [0, -181], [NaN, 0], [0, Infinity]]) {
    assert.equal(getFollowAvailability({ ...site, coordinates: { lat, lon } }).canFollow, false)
}
assert.equal(getFollowAvailability({ ...site, timezone: 'invalid/timezone' }).canFollow, false)
assert.equal(getFollowAvailability({ ...site, weather: { ...site.weather, openMeteoNonCommercial: false } }).canFollow, false)
assert.throws(() => buildWeatherRequest(SITE_CONFIG), /站址/)
const url = new URL(buildWeatherRequest(site))
assert.equal(url.searchParams.get('latitude'), '0')
assert.equal(url.searchParams.get('longitude'), '0')
assert.equal(url.searchParams.get('wind_speed_unit'), 'ms')
assert.equal(url.searchParams.get('timeformat'), 'unixtime')
const proxy = (proxyUrl) => ({ ...site, weather: { enabled: true, provider: 'proxy', proxyUrl } })
// 平台模式受 CSP 限制，禁止直连 open-meteo，只允许站内代理
assert.equal(getFollowAvailability(site, { disallowDirectProvider: true }).canFollow, false, '平台模式禁用直连')
assert.match(getFollowAvailability(site, { disallowDirectProvider: true }).reason, /平台模式/)
assert.equal(getFollowAvailability(proxy('/api/weather'), { disallowDirectProvider: true }).canFollow, true, '平台模式代理可用')
for (const endpoint of ['/api/weather', 'https://example.test/api/weather']) assert.equal(getFollowAvailability(proxy(endpoint)).canFollow, true)
for (const endpoint of ['', '//example.test/api', '/api?key=secret', 'https://u:p@example.test/api', 'http://example.test', 'https:example.test', 'api/weather', '/api#key', '/a\\b']) {
    assert.equal(getFollowAvailability(proxy(endpoint)).canFollow, false, endpoint)
}

for (const condition of ['clear', 'cloudy', 'rain', 'snow']) {
    for (const isDay of [true, false]) {
        const weather = createManualWeather({ condition, isDay })
        assert.equal(weather.condition, condition)
        assert.equal(weather.isDay, isDay)
        assert.equal(weather.source, 'manual')
        assert.equal(weather.temperature, null)
        assert(weather.intensity >= 0 && weather.intensity <= 1)
    }
}
assert.throws(() => createManualWeather({ condition: 'storm' }))
assert.throws(() => createManualWeather({ isDay: 0 }))
assert.equal(createManualWeather({ isDay: false }, createManualWeather({ condition: 'rain' })).condition, 'rain')

assert.equal(normalizeWeather(payload(), start).temperature, 0)
assert.equal(normalizeWeather(payload(), start).windSpeed, 0)
assert.equal(normalizeWeather(payload(), start).status, 'fresh')
for (const [patch, expected] of [
    [{ weather_code: 3 }, 'cloudy'], [{ weather_code: 45 }, 'cloudy'], [{ weather_code: 61 }, 'rain'],
    [{ weather_code: 71 }, 'snow'], [{ rain: 1 }, 'rain'], [{ rain: 2, snowfall: 1 }, 'snow'],
    [{ cloud_cover: 50 }, 'cloudy'], [{ cloud_cover: 49 }, 'clear'],
]) {
    const data = payload(); Object.assign(data.current, patch)
    assert.equal(normalizeWeather(data, start).condition, expected)
}
for (const [field, values] of Object.entries({
    weather_code: [null, '0', 4, 100, 1.1], is_day: [null, true, '1', -1, 2],
    cloud_cover: [null, '12', -1, 101, NaN, Infinity], rain: [null, '0', -1, 501, NaN],
    snowfall: [null, -1, 501], wind_speed_10m: [null, '0', -1, 151], temperature_2m: [null, '0', -101, 71],
})) {
    for (const value of values) {
        const data = payload(); data.current[field] = value
        assert.throws(() => normalizeWeather(data, start), undefined, `${field}: ${value}`)
    }
    const data = payload(); delete data.current[field]
    assert.throws(() => normalizeWeather(data, start), undefined, `缺失 ${field}`)
}
for (const field of Object.keys(payload().current_units)) {
    const data = payload(); delete data.current_units[field]
    assert.throws(() => normalizeWeather(data, start), undefined, `单位缺失 ${field}`)
}
const wrongUnits = payload(); wrongUnits.current_units.wind_speed_10m = 'km/h'
assert.throws(() => normalizeWeather(wrongUnits, start), /单位/)
for (const time of [null, '', '2026-10-23T16:00', '2026-02-30T08:00:00Z', '2026-10-23T25:00:00Z', '2026-10-23T08:00:00+24:00', Infinity, start]) {
    const data = payload(); data.current.time = time
    assert.throws(() => normalizeWeather(data, start), undefined, String(time))
}
assert.equal(parseObservationTime('2026-10-23T16:00:00+08:00'), start)
assert.equal(parseObservationTime('2026-10-23T08:00:00Z'), start)
assert.equal(observationStatus(null, start), 'invalid')
assert.equal(observationStatus(start / 1000 + 1, start), 'future')
assert.equal(observationStatus((start - WEATHER_MAX_AGE_MS) / 1000, start), 'stale')
assert.throws(() => normalizeWeather(payload(start + 1000), start), /未来/)
assert.throws(() => normalizeWeather(payload(start - WEATHER_MAX_AGE_MS), start), /过期/)
assert.equal(normalizeWeather(payload(start - WEATHER_MAX_AGE_MS + 1000), start).status, 'fresh')

function harness(fetchImpl, config = site) {
    let clock = start
    let nextId = 0
    const timers = new Map()
    const events = []
    const controller = createWeatherController(config, {
        now: () => clock, fetchImpl, onChange: (state) => events.push(state),
        setTimeout: (callback, delay) => { const id = ++nextId; timers.set(id, { callback, at: clock + delay }); return id },
        clearTimeout: (id) => timers.delete(id),
    })
    async function flush() { for (let i = 0; i < 20; i += 1) await Promise.resolve() }
    async function advance(delta) {
        const target = clock + delta
        for (;;) {
            const entry = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
            if (!entry) break
            const [id, timer] = entry
            clock = timer.at; timers.delete(id); timer.callback(); await flush()
        }
        clock = target; await flush()
    }
    return { controller, timers, events, flush, advance, now: () => clock }
}

let requests = 0
const initial = harness(async () => { requests += 1; return response(payload()) })
assert.equal(requests, 0, '创建服务绝不请求')
assert.equal(initial.timers.size, 0)
await initial.controller.refresh()
assert.equal(requests, 0, '手动刷新绝不联网')
await initial.controller.setMode('live')
assert.equal(requests, 1)
assert.equal(initial.controller.getSnapshot().weather.source, 'live')
assert.match(initial.controller.getSnapshot().weather.sourceLabel, /Open-Meteo/)
await initial.advance(WEATHER_REFRESH_MS)
assert.equal(requests, 2, '15 分钟刷新')
await initial.advance(WEATHER_REFRESH_MS)
assert.equal(initial.controller.getSnapshot().weather.status, 'stale', '随时间过期')
initial.controller.setManual({ condition: 'snow', isDay: false })
assert.equal(initial.timers.size, 0, '手动停止所有定时器')
assert.equal(initial.controller.getSnapshot().weather.condition, 'snow')
assert.equal(initial.controller.getSnapshot().weather.isDay, false)
const beforeManualWait = requests
await initial.advance(WEATHER_REFRESH_MS * 2)
assert.equal(requests, beforeManualWait)
initial.controller.dispose()

let resolveSlow
let slowCalls = 0
let slowSignal
const slow = harness((_url, { signal }) => { slowCalls += 1; slowSignal = signal; return new Promise((resolve) => { resolveSlow = resolve }) })
const first = slow.controller.setMode('live')
const duplicate = slow.controller.refresh()
assert.strictEqual(first, duplicate, '并发请求复用同一个 Promise')
assert.equal(slowCalls, 1)
slow.controller.setManual({ condition: 'rain' })
assert.equal(slowSignal.aborted, true)
await first
resolveSlow(response(payload()))
await slow.flush()
assert.equal(slow.controller.getSnapshot().weather.condition, 'rain', '迟到请求不得覆盖手动天气')
assert.equal(slow.controller.getSnapshot().weather.source, 'manual')
assert.equal(slow.timers.size, 0)
slow.controller.dispose()

const timeout = harness(() => new Promise(() => {}))
const waiting = timeout.controller.setMode('live')
await timeout.advance(WEATHER_TIMEOUT_MS)
await waiting
assert.match(timeout.controller.getSnapshot().error, /超时/)
assert.equal(timeout.controller.getSnapshot().status, 'stale')
assert.equal(timeout.controller.getSnapshot().weather.status, 'stale')
timeout.controller.dispose()
assert.equal(timeout.timers.size, 0)

let action = 'success'
let observation = start
const retained = harness(async () => {
    if (action === 'network') throw new TypeError('offline')
    if (action === 'abort') { const error = new Error('aborted'); error.name = 'AbortError'; throw error }
    if (action === 'http') return { ok: false, status: 503 }
    if (action === 'json') return { ok: true, json: async () => { throw new SyntaxError() } }
    const data = payload(observation)
    if (action === 'rain') Object.assign(data.current, { weather_code: 61, rain: 2 })
    return response(data)
})
await retained.controller.setMode('live')
const original = retained.controller.getSnapshot().weather
for (action of ['network', 'abort', 'http', 'json']) {
    await retained.controller.refresh()
    assert.equal(retained.controller.getSnapshot().weather.observedAt, original.observedAt)
    assert.equal(retained.controller.getSnapshot().weather.condition, original.condition)
    assert.equal(retained.controller.getSnapshot().weather.status, 'stale')
    assert(retained.controller.getSnapshot().error)
}
action = 'rain'
await retained.controller.refresh()
assert.equal(retained.controller.getSnapshot().weather.condition, 'clear', '相同时间不得换天气')
assert.equal(retained.controller.getSnapshot().weather.status, 'stale', '相同时间不得清除失败标记')
await retained.advance(1000)
observation = start + 1000
await retained.controller.refresh()
assert.equal(retained.controller.getSnapshot().weather.condition, 'rain')
assert.equal(retained.controller.getSnapshot().weather.status, 'fresh')
assert.equal(retained.controller.getSnapshot().error, '')
observation = start
await retained.controller.refresh()
assert.equal(retained.controller.getSnapshot().weather.condition, 'rain', '倒退响应不得应用')
retained.controller.dispose()

let disposedSignal
let resolveDisposed
const disposal = harness((_url, { signal }) => { disposedSignal = signal; return new Promise((resolve) => { resolveDisposed = resolve }) })
const disposalPending = disposal.controller.setMode('live')
const eventCount = disposal.events.length
disposal.controller.dispose(); disposal.controller.dispose()
assert.equal(disposedSignal.aborted, true)
assert.equal(disposal.timers.size, 0)
await disposalPending
resolveDisposed(response(payload()))
await disposal.flush()
await disposal.controller.setMode('live')
await disposal.controller.refresh()
assert.equal(disposal.events.length, eventCount, '卸载后不能发布或再请求')
let blockedRequests = 0
const blocked = harness(async () => { blockedRequests += 1 }, SITE_CONFIG)
await blocked.controller.setMode('live')
await blocked.controller.refresh()
assert.equal(blockedRequests, 0)
assert.match(blocked.controller.getSnapshot().error, /站址/)
blocked.controller.dispose()

console.log('通过：空站址/零经纬度、非商用开关与无密钥代理、手动晴阴雨雪/昼夜、字段及单位严格校验、缺失/过期/未来时间、只跟随新鲜观测、按时间去重及防倒退、显式授权、15min刷新、失败保留并标过期、超时/中止/迟到响应/卸载清理。')
