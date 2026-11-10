// 独立运行：node checks/solar.mjs。无构建、服务器、浏览器、网络或新依赖。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
const dataURL = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const source = await readFile(new URL('../common/solar.js', import.meta.url), 'utf8')
const solarURL = dataURL(source)
const { DAY_MS, DEMO_RATE, SOLAR_UPDATE_MS, resolveSolarSite, zonedParts, timestampAtMinute,
    solarPosition, daylightAt, createDaylightController } = await import(solarURL)
const { SITE_CONFIG } = await import(dataURL(await readFile(new URL('../data/site.js', import.meta.url), 'utf8')))
const epoch = (iso) => Date.parse(iso)
const close = (actual, expected, tolerance = 1e-9) => assert(Math.abs(actual - expected) <= tolerance, `${actual} ≈ ${expected}`)
const realSite = (lat, lon, timezone = 'UTC') => ({ ...SITE_CONFIG, name: '测试站址', coordinates: { lat, lon }, timezone })
const demo = resolveSolarSite(SITE_CONFIG)
assert.deepEqual(SITE_CONFIG.coordinates, { lat: null, lon: null }, '不得猜真实地点')
assert.deepEqual([demo.lat, demo.lon, demo.timezone, demo.isDemo], [30, 120, 'Asia/Shanghai', true])
assert.match(demo.locationLabel, /演示地点.*太阳时间参考点/)
assert.equal(resolveSolarSite(realSite(0, 0)).isDemo, false, '0 经纬度有效')
for (const coordinates of [{ lat: null, lon: 0 }, { lat: '', lon: 0 }, { lat: '0', lon: 0 }, { lat: 91, lon: 0 }, { lat: 0, lon: Infinity }]) {
    assert.equal(resolveSolarSite({ ...SITE_CONFIG, coordinates }).isDemo, true)
}
assert.throws(() => resolveSolarSite({ coordinates: { lat: null, lon: null } }), /演示地点/)
for (const timezone of [null, '', 'bad/timezone']) assert.throws(() => resolveSolarSite(realSite(0, 0, timezone)))
assert.throws(() => resolveSolarSite({ ...SITE_CONFIG, northOffsetDeg: NaN }))
assert.throws(() => solarPosition(NaN, 0, 0))
assert.throws(() => solarPosition('2026-10-23', 0, 0))
assert.throws(() => solarPosition(0, 91, 0))
close(solarPosition(0, 0, 0).solarElevation, solarPosition(epoch('1970-01-01T00:00:00Z'), 0, 0).solarElevation)

// NREL SPA 标准示例：2003-10-17 12:30:30 -07，39.742476N / 105.1786W。
// SPA 折射后高度 39.888378°、方位 194.340241°；此处几何高度应低约 0.02°。
const reference = solarPosition(epoch('2003-10-17T19:30:30Z'), 39.742476, -105.1786)
close(reference.solarElevation, 39.87, 0.06)
close(reference.solarAzimuth, 194.340241, 0.06)
const equator = resolveSolarSite(realSite(0, 0))
const morning = daylightAt(epoch('2026-03-20T06:00:00Z'), equator)
const noon = daylightAt(epoch('2026-03-20T12:00:00Z'), equator)
const evening = daylightAt(epoch('2026-03-20T18:00:00Z'), equator)
const midnight = daylightAt(epoch('2026-03-20T00:00:00Z'), equator)
assert(morning.sunDirection[0] > 0.99)
assert(evening.sunDirection[0] < -0.99)
assert(noon.solarElevation > 87 && midnight.solarElevation < -87)
assert.equal(noon.daylightFactor, 1)
assert.equal(midnight.nightFactor, 1)
// 二分定位实际晨昏阈值，检查边界两侧的方向、高度和渲染因子连续。
for (const rising of [true, false]) {
    for (const threshold of [-18, -6, -0.833, 6]) {
        let low = epoch(rising ? '2026-03-20T03:00:00Z' : '2026-03-20T15:00:00Z')
        let high = low + 6 * 3600000
        while (high - low > 1) {
            const mid = (low + high) / 2
            const below = solarPosition(mid, 0, 0).solarElevation < threshold
            if (below === rising) low = mid
            else high = mid
        }
        const before = daylightAt(low - 125, equator)
        const after = daylightAt(high + 125, equator)
        assert(rising ? before.solarElevation < threshold && after.solarElevation > threshold
            : before.solarElevation > threshold && after.solarElevation < threshold)
        assert(Math.abs(after.solarElevation - before.solarElevation) < 0.002, '晨昏高度连续')
        assert(Math.hypot(...after.sunDirection.map((v, i) => v - before.sunDirection[i])) < 0.001, '晨昏方向连续')
        for (const key of ['daylightFactor', 'twilight', 'nightFactor']) {
            assert(Math.abs(after[key] - before[key]) < 0.001, `晨昏 ${key} 连续`)
        }
    }
}
const rotated = daylightAt(morning.timestamp, resolveSolarSite({ ...realSite(0, 0), northOffsetDeg: 90 }))
close(rotated.solarAzimuth, morning.solarAzimuth)
close(rotated.sunDirection[0], -morning.sunDirection[2])
close(rotated.sunDirection[2], morning.sunDirection[0])
for (const lat of [-90, -89, -30, 0, 30, 89, 90]) {
    for (const date of ['2026-06-21T12:00:00Z', '2026-12-21T00:00:00Z']) {
        const location = resolveSolarSite(realSite(lat, 0))
        const value = daylightAt(epoch(date), location)
        assert(value.solarElevation >= -90 && value.solarElevation <= 90)
        assert(value.solarAzimuth >= 0 && value.solarAzimuth < 360)
        close(Math.hypot(...value.sunDirection), 1)
        for (const key of ['daylightFactor', 'twilight', 'nightFactor']) assert(value[key] >= 0 && value[key] <= 1)
        close(value.daylightFactor + value.twilight + value.nightFactor, 1)
        const next = daylightAt(epoch(date) + 250, location)
        assert(Math.hypot(...next.sunDirection.map((v, i) => v - value.sunDirection[i])) < 0.001, '位置连续')
    }
}
for (const hour of [0, 6, 12, 18, 23]) {
    const time = epoch(`2026-06-21T${String(hour).padStart(2, '0')}:00:00Z`)
    assert(daylightAt(time, resolveSolarSite(realSite(80, 0))).solarElevation > 0, '极昼')
    assert(daylightAt(time, resolveSolarSite(realSite(-80, 0))).solarElevation < 0, '极夜')
}

const shanghai = zonedParts(epoch('2026-10-23T16:01:00Z'), 'Asia/Shanghai')
assert.equal(shanghai.dateLabel, '2026-10-24')
assert.equal(shanghai.timeLabel, '00:01')
assert.equal(zonedParts(epoch('2026-10-23T00:00:00Z'), 'Asia/Shanghai').timeLabel, '08:00')
assert.equal(timestampAtMinute(epoch('2026-10-23T16:01:00Z'), 1439, 'Asia/Shanghai'), epoch('2026-10-24T15:59:00Z'))
const ny = 'America/New_York'
assert.equal(zonedParts(epoch('2026-03-08T06:59:00Z'), ny).timeLabel, '01:59')
assert.equal(zonedParts(epoch('2026-03-08T07:00:00Z'), ny).timeLabel, '03:00')
assert.equal(timestampAtMinute(epoch('2026-03-08T12:00:00Z'), 150, ny), epoch('2026-03-08T07:30:00Z'), 'DST 缺口 02:30 → 03:30')
assert.equal(timestampAtMinute(epoch('2026-11-01T12:00:00Z'), 90, ny), epoch('2026-11-01T05:30:00Z'), 'DST 重叠取较早 01:30')
assert.equal(timestampAtMinute(epoch('2026-03-08T12:00:00Z'), 0, ny), epoch('2026-03-08T05:00:00Z'))
assert.equal(timestampAtMinute(epoch('2026-03-08T12:00:00Z'), 1439, ny), epoch('2026-03-09T03:59:00Z'))
assert.equal(timestampAtMinute(epoch('2026-04-04T16:00:00Z'), 105, 'Australia/Lord_Howe'), epoch('2026-04-04T14:45:00Z'), '半小时 DST 重叠')
for (const value of [-1, 1440, NaN, '0']) assert.throws(() => timestampAtMinute(0, value, 'UTC'))

function harness(config = SITE_CONFIG, start = epoch('2026-10-23T15:59:00Z'), factory = createDaylightController) {
    let wall = start
    let elapsed = 0
    let id = 0
    const timers = new Map()
    const events = []
    const controller = factory(config, {
        now: () => wall, elapsedNow: () => elapsed,
        setTimeout: (callback, delay) => { const key = ++id; timers.set(key, { callback, delay }); return key },
        clearTimeout: (key) => timers.delete(key), onChange: (value) => events.push(value),
    })
    // 故意只派发一次回调，验证后台节流/丢帧时仍按 elapsed 而非 tick 计数。
    function advance(ms, wallDelta = ms) {
        wall += wallDelta; elapsed += ms
        const pending = [...timers.values()]
        timers.clear()
        for (const timer of pending) timer.callback()
    }
    return { controller, events, timers, advance, now: () => wall }
}
const h = harness()
const c = h.controller
assert.equal(c.getSnapshot().timeMode, 'live')
assert.equal(c.getSnapshot().playing, false)
assert.equal(c.getSnapshot().minute, 1439)
assert.equal(h.timers.size, 1)
assert.equal([...h.timers.values()][0].delay, SOLAR_UPDATE_MS)
h.advance(61000)
assert.equal(c.getSnapshot().dateLabel, '2026-10-24')
assert.equal(c.getSnapshot().minute, 0)
assert.equal(c.getSnapshot().daylight.timestamp, h.now())
c.setPlaying(false)
assert.equal(c.getSnapshot().timeMode, 'manual')
assert.equal(h.timers.size, 0)
const frozen = c.getSnapshot().daylight.timestamp
h.advance(5000)
assert.equal(c.getSnapshot().daylight.timestamp, frozen)
c.setMinute(720)
assert.equal(c.getSnapshot().timeLabel, '12:00')
assert.equal(c.getSnapshot().dateLabel, '2026-10-24')
assert.equal(c.getSnapshot().playing, false)
const manualNoon = c.getSnapshot().daylight.timestamp
c.setPlaying(true)
h.advance(1000)
assert.equal(c.getSnapshot().daylight.timestamp, manualNoon + 600000)
assert.equal(c.getSnapshot().minute, 730)
c.setPlaying(false)
const paused = c.getSnapshot().daylight.timestamp
h.advance(9000)
c.setPlaying(true)
h.advance(1234)
assert.equal(c.getSnapshot().daylight.timestamp, paused + 1234 * DEMO_RATE)
h.advance(1000, -3600000)
assert.equal(c.getSnapshot().daylight.timestamp, paused + 2234 * DEMO_RATE, '系统时钟回拨不影响 elapsed 播放')
c.setMinute(0)
assert.equal(c.getSnapshot().minute, 0)
c.advanceDay()
const beforeDay = c.getSnapshot().daylight.timestamp
h.advance(144000)
assert.equal(c.getSnapshot().daylight.timestamp, beforeDay + DAY_MS)
assert.equal(c.getSnapshot().playing, false)
assert.equal(h.timers.size, 0)
assert.equal(c.getSnapshot().dateLabel, '2026-10-25')
c.advanceDay()
h.advance(300000)
assert.equal(c.getSnapshot().daylight.timestamp, beforeDay + 2 * DAY_MS, '长时间节流仍只推进24h')
assert.equal(c.getSnapshot().playing, false)
c.setMinute(2000); assert.equal(c.getSnapshot().minute, 1439)
c.setMinute(-1); assert.equal(c.getSnapshot().minute, 0)
assert.throws(() => c.setMinute(NaN))
assert.throws(() => c.setPlaying('true'))
c.setLive()
assert.equal(c.getSnapshot().timeMode, 'live')
assert.equal(c.getSnapshot().daylight.timestamp, h.now())
assert.equal(h.timers.size, 1)
const lateCallback = [...h.timers.values()][0].callback
const eventCount = h.events.length
c.dispose(); c.dispose(); lateCallback()
c.setLive(); c.advanceDay(); c.setMinute(10); c.setPlaying(true)
assert.equal(h.timers.size, 0)
assert.equal(h.events.length, eventCount, 'dispose 后不得发布、重启或残留 timer')

const dst = harness(realSite(40.7, -74, ny), epoch('2026-03-08T06:59:00Z'))
dst.controller.advanceDay(); dst.advance(1000)
assert.equal(dst.controller.getSnapshot().timeLabel, '03:09')
dst.controller.dispose()
const independent = harness({ ...SITE_CONFIG, weather: { isDay: false } }, epoch('2026-03-20T04:00:00Z'))
independent.controller.setMinute(720)
assert.equal(independent.controller.getSnapshot().daylight.daylightFactor, 1, '天气昼夜不得覆盖手动太阳时间')
independent.controller.dispose()

// 仅替换 Vue 模块边界以核对公开 ref 接口和 scope cleanup；不宣称为 Vue 运行时集成测试。
const vueURL = dataURL(`
export const disposers = []
export const shallowRef = (value) => ({ value })
export const computed = (read) => Object.freeze({ get value() { return read() } })
export const getCurrentScope = () => ({})
export const onScopeDispose = (callback) => disposers.push(callback)
`)
const composableSource = (await readFile(new URL('../common/useDaylight.js', import.meta.url), 'utf8'))
    .replace("from 'vue'", `from '${vueURL}'`).replace("from './solar.js'", `from '${solarURL}'`)
const { useDaylight } = await import(dataURL(composableSource))
const apiHarness = harness(SITE_CONFIG, epoch('2026-10-23T00:00:00Z'), useDaylight)
const api = apiHarness.controller
for (const key of ['daylight', 'timeMode', 'playing', 'minute', 'dateLabel', 'timeLabel', 'locationLabel']) assert('value' in api[key], key)
assert.equal(api.timeMode.value, 'live')
assert.equal(api.minute.value, 480)
api.setMinute(10)
assert.equal(api.minute.value, 10)
assert.equal(api.timeMode.value, 'manual')
api.advanceDay(); apiHarness.advance(1000)
assert.equal(api.minute.value, 20)
assert.equal(api.playing.value, true)
api.setLive()
assert.equal(api.timeMode.value, 'live')
for (const dispose of (await import(vueURL)).disposers) dispose()
assert.equal(apiHarness.timers.size, 0, 'Vue scope 卸载清理')

console.log('通过：NOAA太阳参考值、连续单位方向/北向旋转、昼夜因子/极昼夜、空站址演示/零坐标、Unix毫秒/站址跨日、DST跳时/回拨/半小时切换、live/manual/暂停/回当前、elapsed加速24h停止/节流/时钟回拨、天气独立、ref接口及卸载清timer。')
