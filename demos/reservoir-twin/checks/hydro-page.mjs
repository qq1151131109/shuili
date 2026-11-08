// node checks/hydro-page.mjs；执行真实页面 script setup，离线检查，不启动应用/天气请求。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'

const require = createRequire(new URL('../../../reference/04-frontend3d/three-vue-tres/package.json', import.meta.url))
const Vue = require('vue')
const compiler = require('@vue/compiler-sfc')
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const moduleUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const [pageSource, terrainSource, terrainFieldSource, stationsSource, simulationSource, hydroSource, qualitySource, siteSource] = await Promise.all([
    '../pages/reservoir.vue', '../common/terrain.js', '../common/terrainField.js', '../data/stations.js', '../data/simulation.js',
    '../common/hydroDemo.js', '../common/quality.js', '../data/site.js',
].map(read))
const terrainFieldUrl = moduleUrl(terrainFieldSource)
const terrainUrl = moduleUrl(terrainSource
    .replace("import * as THREE from 'three'", 'const THREE = { MathUtils: { clamp: (v, a, b) => Math.min(b, Math.max(a, v)), lerp: (a, b, t) => a + (b - a) * t } }')
    .replace("'./terrainField.js'", JSON.stringify(terrainFieldUrl)))
const stationsUrl = moduleUrl(stationsSource.replace("'../common/terrain.js'", JSON.stringify(terrainUrl)))
const simulationUrl = moduleUrl(simulationSource.replace("'./stations.js'", JSON.stringify(stationsUrl)))
const simulation = await import(simulationUrl)
const terrainModule = await import(terrainUrl)
const model = await import(moduleUrl(hydroSource.replace("'../data/simulation.js'", JSON.stringify(simulationUrl))))
const { resolveQuality } = await import(moduleUrl(qualitySource))
const { STATION_LIMITS } = await import(stationsUrl)
const { SITE_CONFIG } = await import(moduleUrl(siteSource))
const { descriptor, errors } = compiler.parse(pageSource, { filename: 'reservoir.vue' })
assert.deepEqual(errors, [])
const compiled = compiler.compileScript(descriptor, { id: 'hydro-page-check', inlineTemplate: true })
assert(compiled.bindings.RESERVOIR, '模板使用的 RESERVOIR 必须是 setup 绑定')
assert.match(descriptor.template.content, /RESERVOIR\.floodLimit/)
assert.match(descriptor.template.content, /<WaterLevelPanel/)
assert.match(descriptor.template.content, /<AlarmList/)
const scriptContent = descriptor.scriptSetup?.content || descriptor.script?.content || ''
assert.match(scriptContent, /buildTimeline/)
assert.match(scriptContent, /loadTwinContext\(/)
assert(/(?:RESERVOIR|_unref\(RESERVOIR\))\.floodLimit/.test(compiled.content), '编译模板必须从导入的 RESERVOIR 读取汛限')
assert.doesNotMatch(compiled.content, /_ctx\.RESERVOIR/)
assert.match(descriptor.template.content, /:target="initialTarget"/)
assert.doesNotMatch(descriptor.template.content, /:target="\[/, '相机 target 不能在重渲染时创建新数组')
for (const binding of ['@preset="applyPreset"', '@toggle-play="togglePlay"', '@reset="resetScenario"', '@update="updateScenario"', '@manual="overrideWeather"', '@update:mode="overrideWeatherMode"', '@update:exposure="viewExposure = $event"', ':demo="hydro"', ':elapsed="elapsed"', ':weather="sceneWeather"']) {
    assert(descriptor.template.content.includes(binding), `模板应接线 ${binding}`)
}
const exposed = [
    'initialTarget', 'viewExposure', 'canvasState', 'daylight', 'timeMode', 'scenario', 'hydro', 'liveLevel', 'rain', 'accumulatedRain', 'playing', 'elapsed', 'activePreset', 'notice',
    'stations', 'history', 'readouts', 'gaugeReadout', 'dirty', 'selectedId', 'selectedStation', 'focus', 'resetNonce', 'cruise',
    'hydroWeather', 'weather', 'weatherMode', 'sceneWeather', 'syncHydro', 'snapshotHydro', 'tick', 'applyPreset',
    'togglePlay', 'resetScenario', 'updateScenario', 'overrideWeather', 'overrideWeatherMode', 'resetView', 'toggleCruise', 'selectStation',
].join(', ')
const executable = descriptor.scriptSetup.content.replace(/^import .*$/gm, '') + `\n;globalThis.page = { ${exposed} }`
const plain = (value) => JSON.parse(JSON.stringify(value))
const close = (actual, expected, tolerance = 1e-8) => assert(Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected}`)
function createPage() {
    const mounted = [], unmounted = [], timers = new Map(), weatherCalls = []
    let now = 0, timerId = 0
    const weather = Vue.ref({ condition: 'clear', cloudCover: 15, intensity: 0, label: '独立天气', source: 'manual' })
    const weatherMode = Vue.ref('manual')
    const windowStub = { devicePixelRatio: 1.5, matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {}, location: { search: '' } }
    windowStub.parent = windowStub
    const context = {
        ...simulation, ...model, ...terrainModule, STATION_LIMITS, SITE_CONFIG, resolveQuality,
        loadTwinFlood: async () => ({ available: false, reason: '离线检查不取数' }),
        loadTwinControlSandbox: async () => ({ configured: false, reason: '离线检查不取数' }),
        ref: Vue.ref, reactive: Vue.reactive, computed: Vue.computed, watch: Vue.watch,
        onMounted: (callback) => mounted.push(callback), onBeforeUnmount: (callback) => unmounted.push(callback),
        ACESFilmicToneMapping: 4, PCFSoftShadowMap: 2, SRGBColorSpace: 'srgb',
        performance: { now: () => now },
        window: windowStub,
        URLSearchParams,
        document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
        platformHomeUrl: () => '/',
        isTwinAppStandalone: () => false,
        bootstrapStandalonePlatform: async () => ({ ok: false, reason: 'unauthenticated' }),
        renewStandalonePlatform: async () => ({ ok: false, reason: 'unauthenticated' }),
        RENEW_MS: 240000,
        setInterval: (callback) => { const id = ++timerId; timers.set(id, callback); return id },
        clearInterval: (id) => timers.delete(id), setTimeout: () => ++timerId, clearTimeout() {},
        useWeather: () => ({
            weather, mode: weatherMode, statusText: Vue.ref('独立天气状态'), error: Vue.ref(''), canFollow: Vue.ref(false),
            refresh() { weatherCalls.push(['refresh']) },
            setManual(patch) { weatherCalls.push(['manual', plain(patch)]); weather.value = { ...weather.value, ...patch }; weatherMode.value = 'manual' },
            setMode(mode) { weatherCalls.push(['mode', mode]); weatherMode.value = mode },
        }),
        useDaylight: () => ({ daylight: Vue.ref({}), timeMode: Vue.ref('manual'), playing: Vue.ref(false), minute: Vue.ref(720),
            dateLabel: Vue.ref('测试日期'), timeLabel: Vue.ref('12:00'), locationLabel: Vue.ref('离线'), setMinute() {}, setPlaying() {}, setLive() {} }),
    }
    runInNewContext(executable, context, { filename: 'reservoir.vue <script setup>', timeout: 10000 })
    return {
        p: context.page, weatherCalls,
        mount() { mounted.forEach((callback) => callback()) },
        frame(seconds) { now += seconds * 1000; [...timers.values()].forEach((callback) => callback()) },
        unmount() { unmounted.forEach((callback) => callback()); assert.equal(timers.size, 0) },
    }
}
const checks = []
const check = (name, run) => checks.push({ name, run })
const stable = (p) => plain({ snapshot: p.snapshotHydro(), history: p.history, stations: p.stations.value })
const syncFields = (p) => {
    for (const key of ['level', 'gate', 'inflow', 'rain', 'accumulatedRain', 'elapsed', 'playing']) {
        const actual = key === 'level' ? p.liveLevel.value : ['gate', 'inflow'].includes(key) ? p.scenario[key] : p[key].value
        assert.equal(actual, p.hydro.value[key], `${key} 应同步至页面`)
    }
}

check('视图曝光独立于太阳时间、水位、测点和天气', async () => {
    const { p, weatherCalls } = createPage()
    const before = stable(p)
    const timeMode = p.timeMode.value
    assert.equal(p.viewExposure.value, 'auto')
    p.daylight.value = { daylightFactor: 0, phaseLabel: '夜晚' }
    await Vue.nextTick()
    close(p.canvasState.toneMappingExposure, 1.28)
    p.viewExposure.value = 'original'
    await Vue.nextTick()
    close(p.canvasState.toneMappingExposure, 0.82)
    p.viewExposure.value = 'bright'
    await Vue.nextTick()
    close(p.canvasState.toneMappingExposure, 1.5)
    p.viewExposure.value = 'auto'
    p.daylight.value = { daylightFactor: 1, phaseLabel: '白昼' }
    await Vue.nextTick()
    close(p.canvasState.toneMappingExposure, 0.82)
    assert.equal(p.timeMode.value, timeMode)
    assert.deepEqual(stable(p), before)
    assert.deepEqual(weatherCalls, [])
})

check('默认 options.level、RESERVOIR 完整模板绑定和初始读数', () => {
    const { p } = createPage()
    assert.equal(p.hydro.value.level, simulation.SCENARIO_DEFAULTS.levelTarget)
    assert.equal(p.hydro.value.startLevel, p.liveLevel.value)
    assert.equal(p.hydro.value.peakLevel, p.liveLevel.value)
    assert.equal(p.hydro.value.mode, null)
    assert.equal(p.activePreset.value, 'idle')
    assert.equal(p.playing.value, false)
    assert.equal(p.dirty.value, false)
    syncFields(p)
    assert(p.stations.value.length >= 4)
    assert.equal(p.stations.value.find((s) => s.id === 'level').value, p.liveLevel.value)
    assert(Object.values(p.history).every((values) => values.length === 1))
})
check('syncHydro / snapshot 使用当前显示值并保留模型续接字段', () => {
    const { p } = createPage()
    const state = model.stepHydroDemo(model.startHydroDemo(model.createHydroState({ level: 184.7, accumulatedRain: 19, elapsed: 1200 }), 'rain'), 3.25)
    p.syncHydro(state)
    syncFields(p)
    assert.equal(p.notice.value, state.notice)
    assert.deepEqual(plain(p.snapshotHydro()), plain(state))
    p.liveLevel.value = 184.9; p.scenario.gate = 33; p.scenario.inflow = 456
    p.rain.value = 12; p.accumulatedRain.value = 80; p.elapsed.value = 999; p.playing.value = false
    const snapshot = p.snapshotHydro()
    assert.deepEqual(plain(Object.fromEntries(['level', 'gate', 'inflow', 'rain', 'accumulatedRain', 'elapsed', 'playing'].map((key) => [key, snapshot[key]]))),
        { level: 184.9, gate: 33, inflow: 456, rain: 12, accumulatedRain: 80, elapsed: 999, playing: false })
    assert.deepEqual(plain(snapshot.segmentStart), plain(state.segmentStart))
    assert.deepEqual(plain(snapshot._anchor), plain(state._anchor))
})
check('完整模式经真实 timer 每 250ms 推进，45s 开闸、75s 起涨退水后自动停机', () => {
    const harness = createPage(), { p } = harness
    const target = p.initialTarget
    harness.mount()
    p.applyPreset('full')
    assert.equal(p.selectedId.value, 'level')
    assert.equal(p.activePreset.value, 'full')
    const levels = [p.liveLevel.value]
    for (let frame = 1; frame <= 300; frame += 1) {
        harness.frame(0.25)
        levels.push(p.liveLevel.value)
        syncFields(p)
        if (frame <= 180) assert.equal(p.scenario.gate, 0)
        if (frame === 180) assert.equal(p.hydro.value.phase, 'opening')
        if (frame < 300) assert.equal(p.playing.value, true)
    }
    assert.equal(p.playing.value, false)
    assert.equal(p.hydro.value.completed, true)
    assert.equal(p.hydro.value.phase, 'completed')
    close(p.hydro.value.realElapsed, 75)
    close(p.elapsed.value, 22500)
    assert(Math.max(...levels) > levels[0] + 0.5)
    assert(p.liveLevel.value < Math.max(...levels) - 0.1)
    assert(p.readouts.value.trend === 'steady')
    assert(p.accumulatedRain.value > 100)
    assert(Object.values(p.history).every((values) => values.length >= 75 && values.length <= 120), '历史应涵盖完整 75s 演示且不超过上限')
    assert.strictEqual(p.initialTarget, target)
    assert.deepEqual(plain(target), [-48, 22, -145])
    const stopped = stable(p)
    harness.frame(200)
    p.togglePlay()
    harness.frame(10)
    assert.deepEqual(stable(p), stopped)
    harness.unmount()
})
check('后台大步推进保留完整涨退水过程和峰值历史', () => {
    const { p } = createPage()
    p.applyPreset('full')
    p.tick(75)
    assert.equal(p.hydro.value.completed, true)
    assert(p.history.level.length >= 75)
    assert(Math.max(...p.history.level) > 185.5)
    assert(p.history.level.at(-1) < Math.max(...p.history.level) - 0.9)
})
check('切换 release 保持水位、累计雨量、累计时间与峰值，重复点击不重置', () => {
    const { p } = createPage()
    p.applyPreset('rain'); p.tick(12.37)
    const before = plain(p.snapshotHydro())
    p.applyPreset('release')
    for (const key of ['level', 'gate', 'inflow', 'rain', 'accumulatedRain', 'elapsed', 'realElapsed', 'peakLevel']) assert.equal(p.hydro.value[key], before[key], key)
    assert.equal(p.hydro.value.startLevel, before.level)
    const starting = plain(p.snapshotHydro())
    p.applyPreset('release')
    assert.deepEqual(plain(p.snapshotHydro()), starting)
    p.tick(40)
    assert.equal(p.playing.value, false)
    close(p.elapsed.value, before.elapsed + 12000)
    assert(p.accumulatedRain.value >= before.accumulatedRain)
    assert(p.liveLevel.value < before.level)
})
check('pause 稳定、暂停时同模式按钮不推进、恢复不补算暂停时间', () => {
    const harness = createPage(), { p } = harness
    harness.mount(); p.applyPreset('full'); harness.frame(13.37); p.togglePlay()
    const paused = stable(p)
    harness.frame(500)
    assert.deepEqual(stable(p), paused)
    p.applyPreset('full')
    assert.deepEqual(stable(p).snapshot, paused.snapshot)
    const elapsed = p.elapsed.value
    p.togglePlay(); harness.frame(0.25)
    close(p.elapsed.value, elapsed + 75)
    assert.equal(p.playing.value, true)
    harness.unmount()
})
check('reset 归零过程和历史，保留相机 target 引用，恢复独立天气', () => {
    const { p } = createPage(), target = p.initialTarget
    p.applyPreset('full'); p.tick(24); p.resetScenario()
    syncFields(p)
    assert.equal(p.liveLevel.value, simulation.SCENARIO_DEFAULTS.levelTarget)
    assert.deepEqual(plain(p.scenario), simulation.SCENARIO_DEFAULTS)
    assert.equal(p.elapsed.value, 0)
    assert.equal(p.hydro.value.realElapsed, 0)
    assert.equal(p.accumulatedRain.value, 0)
    assert.equal(p.rain.value, 0)
    assert.equal(p.hydro.value.mode, null)
    assert.equal(p.hydro.value.completed, false)
    assert.equal(p.activePreset.value, 'idle')
    assert.equal(p.dirty.value, false)
    assert.equal(p.hydroWeather.value, false)
    assert.strictEqual(p.sceneWeather.value, p.weather.value)
    assert.equal(p.selectedId.value, 'level')
    assert(Object.values(p.history).every((values) => values.length === 1))
    assert.strictEqual(p.initialTarget, target)
    const reset = stable(p); p.tick(100); assert.deepEqual(stable(p), reset)
})
check('manual 参数暂停并限制范围，按真实库容平衡推进，雨量按情景时间积分', () => {
    const { p } = createPage()
    p.applyPreset('rain'); p.tick(3)
    p.updateScenario('levelTarget', 180)
    p.updateScenario('gate', 0); p.updateScenario('inflow', 100)
    assert.equal(p.playing.value, false)
    assert.equal(p.hydro.value.mode, 'custom')
    assert.equal(p.activePreset.value, 'custom')
    assert.equal(p.liveLevel.value, 180)
    assert.equal(p.hydro.value.startLevel, 180)
    assert.equal(p.hydro.value.peakLevel, 180)
    assert.equal(p.elapsed.value, 0)
    const before = plain(p.snapshotHydro())
    p.togglePlay(); p.tick(1)
    close((simulation.volumeWan(p.liveLevel.value) - simulation.volumeWan(180)) * 10000, 30000, 1e-6)
    close(p.elapsed.value, 300)
    close(p.accumulatedRain.value - before.accumulatedRain, before.rain * 300 / 3600)
    assert(p.hydro.value.peakLevel >= p.liveLevel.value)
    p.updateScenario('gate', 150); assert.equal(p.scenario.gate, 100)
    p.updateScenario('inflow', -10); assert.equal(p.scenario.inflow, 0)
    p.updateScenario('levelTarget', 200); assert.equal(p.liveLevel.value, 190)
    const unchanged = stable(p)
    p.updateScenario('unknown', 2); p.updateScenario('gate', NaN); p.updateScenario('inflow', Infinity)
    assert.deepEqual(stable(p), unchanged)
})
check('manual 累计实际播放时间与累计情景时间按 rate 同步', () => {
    const { p } = createPage()
    p.updateScenario('inflow', 100); p.togglePlay(); p.tick(1.25)
    close(p.elapsed.value, 375)
    close(p.hydro.value.realElapsed, 1.25)
    p.applyPreset('full'); p.tick(75)
    close(p.hydro.value.realElapsed, p.elapsed.value / 300)
})
check('manual levelTarget 重设起点后 hydro 与 snapshot 的 elapsed 立即一致', () => {
    const { p } = createPage()
    p.applyPreset('rain'); p.tick(5); p.updateScenario('levelTarget', 180)
    assert.equal(p.elapsed.value, 0)
    assert.equal(p.hydro.value.elapsed, p.snapshotHydro().elapsed)
    close(p.hydro.value.realElapsed, 0)
})
check('manual 到达水位边界后页面与模型同步暂停', () => {
    const { p } = createPage()
    p.updateScenario('levelTarget', 168); p.updateScenario('gate', 100); p.updateScenario('inflow', 0)
    p.togglePlay(); p.tick(1)
    assert.equal(p.liveLevel.value, 168)
    assert.equal(p.playing.value, false)
    assert.equal(p.hydro.value.playing, false)
    assert.equal(p.snapshotHydro().playing, false)
    const stopped = stable(p)
    p.tick(10)
    assert.deepEqual(stable(p), stopped)
})
check('相机 target 在选测点、巡航和视角重置后仍保持原引用', () => {
    const { p } = createPage(), target = p.initialTarget
    p.applyPreset('full'); p.tick(1); p.toggleCruise(); p.resetView(); p.resetScenario()
    assert.strictEqual(p.initialTarget, target)
    assert.deepEqual(plain(target), [-48, 22, -145])
})
check('weather override 仅覆盖特效，播放继续且不污染水文雨量/累计/读数', () => {
    const harness = createPage(), control = createPage(), { p } = harness
    p.applyPreset('full'); control.p.applyPreset('full'); p.tick(8); control.p.tick(8)
    assert.equal(p.hydroWeather.value, true)
    assert.equal(p.sceneWeather.value.condition, 'rain')
    assert.equal(p.sceneWeather.value.intensity, 1)
    const before = stable(p)
    p.overrideWeather({ condition: 'snow', intensity: 0.7 })
    assert.equal(p.hydroWeather.value, false)
    assert.equal(p.sceneWeather.value.condition, 'snow')
    assert.deepEqual(stable(p), before)
    p.tick(5); control.p.tick(5)
    assert.deepEqual(stable(p), stable(control.p))
    p.overrideWeatherMode('live')
    assert.equal(p.weatherMode.value, 'live')
    assert.equal(p.hydroWeather.value, false)
    assert.deepEqual(harness.weatherCalls, [['manual', { condition: 'snow', intensity: 0.7 }], ['mode', 'live']])
    p.applyPreset('release')
    assert.equal(p.hydroWeather.value, true)
    p.overrideWeatherMode('manual')
    assert.equal(p.hydroWeather.value, false)
})

check('下游水尺入口、独立趋势、切段保留视角与恢复起点', () => {
    const { p } = createPage()
    assert.equal(p.stations.value.length, 10)
    p.selectStation('tailwater')
    assert.equal(p.selectedId.value, 'tailwater')
    assert.equal(p.gaugeReadout.value.level, simulation.TAILWATER_DEFAULTS.level)
    p.applyPreset('release')
    assert.equal(p.selectedId.value, 'tailwater', '启动时保留下游读尺视角')
    p.tick(15)
    assert(p.hydro.value.tailwater > simulation.TAILWATER_DEFAULTS.level)
    assert.equal(p.gaugeReadout.value.level, p.hydro.value.tailwater)
    assert.equal(p.stations.value.find(s => s.id === 'tailwater').value, p.hydro.value.tailwater)
    assert.equal(p.gaugeReadout.value.trend, 'rising')
    assert.equal(p.readouts.value.trend, 'falling', '上下游应允许相反趋势')
    p.togglePlay()
    const paused = stable(p)
    p.tick(120)
    assert.deepEqual(stable(p), paused)
    assert.equal(p.gaugeReadout.value.trend, 'steady')
    p.applyPreset('full')
    assert.equal(p.hydro.value.startTailwater, paused.snapshot.tailwater)
    assert.equal(p.selectedId.value, 'tailwater')
    p.resetScenario()
    assert.equal(p.selectedId.value, 'tailwater')
    assert.equal(p.hydro.value.tailwater, simulation.TAILWATER_DEFAULTS.level)
    assert.equal(p.hydro.value.peakTailwater, simulation.TAILWATER_DEFAULTS.level)
    assert.equal(p.history.tailwater.length, 1)
})
check('手动关闸后尾水延迟回落，独立于上游净流量', () => {
    const { p } = createPage()
    p.applyPreset('release'); p.tick(20)
    const elevated = p.hydro.value.tailwater
    p.selectStation('tailwater'); p.updateScenario('gate', 0)
    p.togglePlay(); p.tick(1)
    assert(p.hydro.value.tailwater < elevated)
    assert.equal(p.gaugeReadout.value.trend, 'falling')
    assert.equal(p.readouts.value.trend, 'rising')
})

let failed = 0
for (const { name, run } of checks) {
    try { await run(); console.log(`PASS ${name}`) }
    catch (error) { failed += 1; console.error(`FAIL ${name}\n${error.stack}`) }
}
console.log(`页面回归：${checks.length - failed}/${checks.length} 通过。真实 Vue refs/reactive/computed + 真实 script setup；完整 SFC 静态编译；天气、生命周期和 timer 为可控替身。未执行 build/server/browser/git。`)
if (failed) process.exitCode = 1
