// 离线检查：node checks/daylight-ui.mjs。不启动构建、服务器、浏览器或真实网络。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'

const require = createRequire(new URL('../../../reference/04-frontend3d/three-vue-tres/package.json', import.meta.url))
const compiler = require('@vue/compiler-sfc')
const { computed, ref, watch, nextTick, effectScope } = require('vue')
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const descriptors = new Map()
for (const path of ['../pages/reservoir.vue', '../components/hud/EnvironmentPanel.vue', '../components/hud/StationList.vue', '../components/hud/HudHeader.vue']) {
    const source = await read(path)
    const { descriptor, errors } = compiler.parse(source, { filename: path })
    assert.deepEqual(errors, [], path)
    const script = compiler.compileScript(descriptor, { id: path })
    const template = compiler.compileTemplate({ source: descriptor.template.content, filename: path, id: path, compilerOptions: { bindingMetadata: script.bindings } })
    assert.deepEqual(template.errors, [], path)
    for (const style of descriptor.styles.filter((style) => !style.src)) {
        assert.deepEqual(compiler.compileStyle({ source: style.content, filename: path, id: path, scoped: style.scoped }).errors, [], path)
    }
    descriptors.set(path, descriptor)
}
const css = await read('../components/hud/reservoir.css')
assert.deepEqual(compiler.compileStyle({ source: css, filename: 'reservoir.css', id: 'reservoir' }).errors, [])

// 执行实际 setup 逻辑，提供 Vue refs / computed / watch；不挂载 DOM。
function setup(path, props, names, extra = {}) {
    const events = []
    const scope = effectScope()
    const source = descriptors.get(path).scriptSetup.content.replace(/^import .*$/gm, '')
    const result = scope.run(() => runInNewContext(`${source}\n;({ ${names.join(', ')} })`, {
        computed, ref, watch,
        defineProps: () => props,
        defineEmits: () => (...args) => events.push(args),
        ...extra,
    }))
    return { result, events, stop: () => scope.stop() }
}
const weatherProps = {
    weather: { status: 'manual', source: 'manual', observedAt: null },
    mode: 'manual', timeMode: 'live', timePlaying: false, status: '',
}
const environment = setup('../components/hud/EnvironmentPanel.vue', weatherProps,
    ['updateMinute', 'timeState', 'weatherState', 'fallbackStatus'], { WEATHER_CONDITIONS: [] })
assert.equal(environment.result.timeState.value, '跟随当前')
for (const [value, expected] of [['0', 0], ['1439', 1439], ['1440', 1439], ['-4', 0], ['12.7', 13]]) {
    environment.result.updateMinute({ target: { value } })
    const event = environment.events.at(-1)
    assert.equal(event[0], 'update:timeMinute')
    assert.equal(event[1], expected)
}
const eventCount = environment.events.length
environment.result.updateMinute({ target: { value: 'invalid' } })
assert.equal(environment.events.length, eventCount)
assert(environment.events.every(([name]) => name === 'update:timeMinute'), '时间操作不得隐式触发天气事件')
environment.stop()
for (const [timeMode, timePlaying, expected] of [['manual', true, '加速播放中'], ['manual', false, '手动时间']]) {
    const state = setup('../components/hud/EnvironmentPanel.vue', { ...weatherProps, timeMode, timePlaying }, ['timeState'], { WEATHER_CONDITIONS: [] })
    assert.equal(state.result.timeState.value, expected)
    state.stop()
}

// 摘要天气仅取真实条件枚举；旧 label / isDay 与太阳阶段矛盾时不得泄漏昼夜文本。
const { WEATHER_CONDITIONS, weatherConditionLabel } = await import(`data:text/javascript;base64,${Buffer.from(await read('../data/weather.js')).toString('base64')}`)
for (const { value: condition, label } of WEATHER_CONDITIONS) {
    for (const isDay of [true, false]) {
        // 天气对象上的 label 可能带"白天/夜晚"，摘要必须按枚举取值。
        const leaked = { condition, isDay, label: `${label} · ${isDay ? '白天' : '夜晚'}` }
        assert.equal(weatherConditionLabel(leaked.condition), label)
        assert.doesNotMatch(weatherConditionLabel(leaked.condition), /白天|夜晚/)
    }
}
assert.equal(weatherConditionLabel('unknown'), '天气未知')

// 与真实监测定义核对：不改变数组或读数对象，不遗失 source。
const definitionSource = (await read('../data/stations.js')).replace(/^import .*$/gm, '')
const definitions = runInNewContext(`${definitionSource.replace(/^export /gm, '')}\n;STATION_DEFS`, { SCENE: { elevationToY: (value) => value, water: { riverY: -1.1 } }, terrainHeight: () => 0 })
const readings = Object.freeze(Array.from(definitions, (station) => Object.freeze({ ...station, text: '1.00', source: '本地情景模拟（非实测）', tone: station.id === 'rain' ? 'warn' : 'normal' })))
const stationProps = { stations: readings, selectedId: ref('').value }
const list = setup('../components/hud/StationList.vue', stationProps, ['group', 'keyStations', 'moreStations', 'visibleStations', 'moreAlarmCount'])
const keyIds = Array.from(list.result.visibleStations.value, (station) => station.id)
assert.deepEqual(keyIds, ['level', 'tailwater', 'gate', 'disp', 'seepage', 'seep'])
assert.equal(list.result.moreStations.value.length, 4)
assert.equal(list.result.moreAlarmCount.value, 1)
list.result.group.value = 'more'
const moreIds = Array.from(list.result.visibleStations.value, (station) => station.id)
assert.deepEqual(moreIds, ['rain', 'dispRight', 'dispBench', 'out'])
assert.equal(new Set([...keyIds, ...moreIds]).size, readings.length)
for (const station of [...list.result.keyStations.value, ...list.result.moreStations.value]) {
    assert.strictEqual(station, readings.find((reading) => reading.id === station.id))
    assert.equal(station.source, '本地情景模拟（非实测）')
}
list.stop()
// 外部场景选中“更多”测点时自动切换分组。
const { reactive } = require('vue')
const selectionProps = reactive({ stations: readings, selectedId: '' })
const selection = setup('../components/hud/StationList.vue', selectionProps, ['group'])
selectionProps.selectedId = 'dispRight'
await nextTick()
assert.equal(selection.result.group.value, 'more')
selectionProps.selectedId = 'seepage'
await nextTick()
assert.equal(selection.result.group.value, 'key')
selection.stop()

const page = descriptors.get('../pages/reservoir.vue')
assert.match(page.scriptSetup.content, /useDaylight\(SITE_CONFIG\)/)
assert.match(page.scriptSetup.content, /playing: timePlaying, minute: timeMinute/)
assert.match(page.template.content, /:daylight="daylight"/)
assert.match(page.template.content, /@update:time-minute="setMinute"/)
assert.match(page.template.content, /@time-play="setPlaying\(!timePlaying\)"/)
assert.match(page.template.content, /@time-live="setLive"/)
assert.match(page.template.content, /:clock="headerClock"/)
assert.match(page.template.content, /:updated-at="updatedAt"/)
const panel = descriptors.get('../components/hud/EnvironmentPanel.vue').template.content
// 时间和天气统一在场景 HUD 头显示，面板只保留设置入口，不再重复摘要。
assert.doesNotMatch(panel, /\{\{ weatherLabel \}\}/)
assert.doesNotMatch(panel, /daylight\.phaseLabel/)
assert.doesNotMatch(panel, /weather\.label\b/)
const header = descriptors.get('../components/hud/HudHeader.vue').template.content
assert.match(header, /\{\{ weatherLabel/)
assert.match(header, /\{\{ daylightLabel/)
assert.doesNotMatch(header, /weather\.label\b/,'HUD 头不能直接读 weather.label')
assert.match(page.template.content, /:daylight-label="daylight.phaseLabel \|\| ''"/)
assert.match(page.template.content, /:weather-label="weatherLabel"/)
assert.match(panel, /min="0" max="1439" step="1"/)
assert.match(panel, /\[0, 6, 12, 18, 24\]/)
assert.match(panel, /:disabled="!canFollow"/)
assert.match(panel, /timeMode === 'manual' && mode === 'live'/)
assert.match(panel, /并非所选时间的历史天气或预报/)
assert.doesNotMatch(panel, /weather-day|weather-night|isDay/)
for (const quality of ['auto', 'balanced', 'high']) assert(panel.includes(`value="${quality}"`))
assert.match(panel, /<details class="rt-environment-info">/)

// 仅静态布局约束；实际像素与遮挡仍须后续视觉验收。
assert.match(css, /grid-auto-rows: minmax\(46px, auto\)/)
assert.match(css, /@media \(max-width: 700px\), \(max-height: 640px\)/)
assert.match(css, /\.rt-station-groups button \{ min-height: 44px/)
assert.match(css, /\.rt-station-meta small \{ font-size: 8px; \}/)
console.log('通过：3 个授权 SFC 和 CSS 静态编译、分钟边界/事件、摘要天气条件不混入旧昼夜标签、时间天气独立、阶段与时钟接线、关键6项/更多4项及告警/source保留、外部选点切组、响应式规则。未执行浏览器或视觉验收。')
