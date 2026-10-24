// 离线 UI 检查：node checks/hydro-ui.mjs；不构建、不启动服务器或浏览器。
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'

const require = createRequire(new URL('../../../reference/04-frontend3d/three-vue-tres/package.json', import.meta.url))
const compiler = require('@vue/compiler-sfc')
const Vue = require('vue')
const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const descriptors = new Map()
function component(source, filename) {
    const { descriptor, errors } = compiler.parse(source, { filename })
    assert.deepEqual(errors, [], filename)
    const script = compiler.compileScript(descriptor, { id: filename, inlineTemplate: true })
    for (const style of descriptor.styles.filter((style) => !style.src)) {
        assert.deepEqual(compiler.compileStyle({ source: style.content, filename, id: filename, scoped: style.scoped }).errors, [], filename)
    }
    descriptors.set(filename, descriptor)
    const executable = script.content.replace(/import\s*\{([^}]+)\}\s*from\s*['"]vue['"]/g, (_, bindings) =>
        `const { ${bindings.replace(/\bas\b/g, ':')} } = Vue`).replace('export default', 'module.exports =')
    const module = { exports: {} }
    runInNewContext(executable, { module, Vue }, { filename })
    return module.exports
}
const panelPath = '../components/hud/ScenarioPanel.vue'
const overlayPath = '../components/hud/HydroGaugeOverlay.vue'
const Panel = component(await read(panelPath), panelPath)
const Overlay = component(await read(overlayPath), overlayPath)
const css = await read('../components/hud/reservoir.css')
assert.deepEqual(compiler.compileStyle({ source: css, filename: 'reservoir.css', id: 'hydro' }).errors, [])

// 使用 Vue 内存 renderer 执行真实模板和事件；不依赖 DOM 或浏览器。
const node = (type, text = '') => ({ type, text, props: {}, style: {}, children: [], parent: null })
const renderer = Vue.createRenderer({
    createElement: (type) => node(type), createText: (text) => node('#text', text), createComment: (text) => node('#comment', text),
    setText: (target, text) => { target.text = text },
    setElementText: (target, text) => { target.children = []; target.text = text },
    patchProp: (target, key, previous, value) => { target.props[key] = value },
    parentNode: (target) => target.parent,
    nextSibling: (target) => target.parent?.children[target.parent.children.indexOf(target) + 1] || null,
    insert(target, parent, anchor = null) {
        if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
        target.parent = parent
        const index = anchor ? parent.children.indexOf(anchor) : -1
        parent.children.splice(index < 0 ? parent.children.length : index, 0, target)
    },
    remove(target) {
        if (target.parent) target.parent.children.splice(target.parent.children.indexOf(target), 1)
        target.parent = null
    },
})
const flatten = (target) => [target, ...target.children.flatMap(flatten)]
const text = (target) => target.text + target.children.map(text).join('')
const byTestId = (root, id) => flatten(root).find((target) => target.props['data-testid'] === id)
const render = (Component, props, root = node('root')) => {
    renderer.render(Vue.h(Component, props), root)
    return root
}
const scenario = Object.freeze({ levelTarget: 180, gate: 20, inflow: 320 })
const readouts = Object.freeze({ level: 182.4, discharge: 400, netFlow: -80, volume: 2500, rain: 36 })
const events = []
const props = {
    scenario, readouts,
    onPreset: (mode) => events.push(['preset', mode]),
    onReset: () => events.push(['reset']),
    onTogglePlay: () => events.push(['toggle-play']),
    onUpdate: (...args) => events.push(['update', ...args]),
}
// 不传 demo、accumulatedRain、levelChange、trend，确认旧调用仍可用。
const root = render(Panel, props)
assert.equal(byTestId(root, 'scenario-panel').props['data-expanded'], false)
assert.equal(text(byTestId(root, 'readout-start-level')), '180.00m')
assert.equal(text(byTestId(root, 'readout-level-change')), '+2.40m')
assert.equal(text(byTestId(root, 'readout-accumulated-rain')), '0.0mm')
assert.equal(text(byTestId(root, 'readout-trend')), '当前回落', '当前趋势须由净流量判断，不能误用累计涨落')
assert.equal(text(byTestId(root, 'readout-level-change').parent), '较起点+2.40m')
assert(!flatten(byTestId(root, 'scenario-summary')).includes(byTestId(root, 'readout-trend')), '当前趋势与较起点累计变化分开标注')
assert.equal(byTestId(root, 'demo-progress').props.value, 0)
assert.equal(byTestId(root, 'toggle-simulation').props.disabled, false)
for (const [mode, label] of [['rain', '降雨涨水'], ['release', '开闸退水'], ['full', '完整演示']]) {
    const button = byTestId(root, `preset-${mode}`)
    assert.equal(text(button), label)
    button.props.onClick()
}
byTestId(root, 'toggle-simulation').props.onClick()
byTestId(root, 'reset-baseline').props.onClick()
for (const [id, field, value] of [['slider-level', 'levelTarget', '184.2'], ['slider-gate', 'gate', '65'], ['slider-inflow', 'inflow', '500']]) {
    byTestId(root, id).props.onInput({ target: { value } })
    assert.deepEqual(events.at(-1), ['update', field, Number(value)])
}
assert.deepEqual(events.slice(0, 5), [['preset', 'rain'], ['preset', 'release'], ['preset', 'full'], ['toggle-play'], ['reset']])
const demo = { mode: 'full', phase: 'release', phaseLabel: '开闸调节', progress: 0.54, completed: false, rate: 300, startLevel: 179, peakLevel: 184 }
const enhanced = { ...props, playing: true, elapsed: 1500, notice: '净流量为负，水位回落', demo, readouts: { ...readouts, accumulatedRain: 46.5, levelChange: 3.4, trend: 'falling' } }
render(Panel, enhanced, root)
assert.equal(byTestId(root, 'preset-full').props['aria-pressed'], true)
assert.equal(text(byTestId(root, 'readout-start-level')), '179.00m')
assert.equal(text(byTestId(root, 'readout-level-change')), '+3.40m')
assert.equal(text(byTestId(root, 'readout-accumulated-rain')), '46.5mm')
assert.equal(text(byTestId(root, 'scenario-notice')), enhanced.notice)
assert.equal(byTestId(root, 'demo-progress').props.value, 0.54)
assert.equal(text(byTestId(root, 'toggle-simulation')), '暂停')
assert.equal(text(byTestId(root, 'simulation-elapsed')), '情景 25.0 min')
// 阶段与 notice 不在 v-show 抽屉内，折叠时仍存在。
const drawer = flatten(root).find((target) => target.props.id === 'rt-scenario-controls')
assert(!flatten(drawer).includes(byTestId(root, 'demo-phase')))
assert(!flatten(drawer).includes(byTestId(root, 'scenario-notice')))
render(Panel, { ...enhanced, playing: false, demo: { ...demo, completed: true } }, root)
assert.equal(byTestId(root, 'toggle-simulation').props.disabled, true)
assert.equal(byTestId(root, 'demo-progress').props.value, 1)
assert(text(byTestId(root, 'demo-phase')).includes('已完成'))
for (const [value, expected] of [[-1, 0], [2, 1], [NaN, 0]]) {
    render(Panel, { ...enhanced, demo: { ...demo, progress: value } }, root)
    assert.equal(byTestId(root, 'demo-progress').props.value, expected)
}

const overlayProps = { visible: true, level: 181.25, startLevel: 180, peakLevel: 184, trend: 'falling', phaseLabel: '开闸调节', playing: true }
const overlay = render(Overlay, overlayProps)
assert.equal(text(byTestId(overlay, 'gauge-level-change')), '+1.25')
assert.equal(text(byTestId(overlay, 'gauge-level-change').parent), '较起点 m+1.25')
assert(text(overlay).includes('当前回落'))
assert(text(overlay).includes('进行中'))
assert(!byTestId(overlay, 'view-gate'), '未接线时不显示看闸门按钮')
assert(text(overlay).includes('上游水尺'))
render(Overlay, { ...overlayProps, label: '下游水尺', sourceNote: '简化泄量—尾水响应 · 示意非实测' }, overlay)
assert.equal(text(byTestId(overlay, 'gauge-label')), '下游水尺')
assert(text(overlay).includes('简化泄量—尾水响应'))
assert.equal(byTestId(overlay, 'hydro-gauge-overlay').props['aria-label'], '下游水尺演示读数')
let gateViews = 0
const onViewGate = () => { gateViews += 1 }
render(Overlay, { ...overlayProps, onViewGate }, overlay)
assert.equal(gateViews, 0, '挂载和更新不能自动切换视角')
byTestId(overlay, 'view-gate').props.onClick()
assert.equal(gateViews, 1)
for (const phaseLabel of ['演示完成', '完整演示结束', '边界停止']) {
    render(Overlay, { ...overlayProps, phaseLabel, playing: false, onViewGate }, overlay)
    assert(text(overlay).includes('已结束'))
    assert(!text(overlay).includes('已暂停'))
}
assert.equal(gateViews, 1, '阶段变化不能自动切换视角')
render(Overlay, { ...overlayProps, level: 179.5, playing: false }, overlay)
assert.equal(text(byTestId(overlay, 'gauge-level-change')), '-0.50')
assert(text(overlay).includes('已暂停'))
render(Overlay, { visible: true }, overlay)
assert.equal(text(byTestId(overlay, 'gauge-level')), '—')
render(Overlay, {}, overlay)
assert(!byTestId(overlay, 'hydro-gauge-overlay'), 'visible 默认 false')

const panelSource = descriptors.get(panelPath)
assert.doesNotMatch(panelSource.template.content, /1 s = 1 min|雨量为固定情景值|日常巡检|暴雨预警/)
assert.match(panelSource.scriptSetup.content, /rate: 300/)
assert.match(css, /:root\s*\{[^}]*--rt-environment-bottom:/)
assert.match(css, /\.rt-right-panels\s*\{[^}]*bottom: var\(--rt-right-bottom\)/)
assert.match(css, /\.rt-stations\s*\{[^}]*bottom: var\(--rt-side-bottom\)/)
assert.match(css, /\.rt-hydro-gauge\s*\{[^}]*width: 264px;[^}]*pointer-events: none/)
assert.match(css, /\.rt-hydro-gauge \.rt-btn\s*\{[^}]*pointer-events: auto/)
const mobileCss = css.slice(css.indexOf('@media (max-width: 700px), (max-height: 640px)'))
assert.match(mobileCss, /\.rt-hydro-gauge\s*\{[^}]*top: calc\(100% \+ 12px\);[^}]*bottom: auto;[^}]*left: 50%;[^}]*transform: translateX\(-50%\);[^}]*max-width: calc\(100% - 24px\)/)
assert.match(mobileCss, /\.rt-canvas:has\(> \.rt-hydro-gauge\)\s*\{[^}]*margin-bottom: var\(--rt-gauge-space\)/)
assert.match(mobileCss, /\.rt-actions\s*\{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
assert.match(mobileCss, /\.rt-hydro-gauge \.rt-btn\s*\{[^}]*min-height: 44px/)
assert.doesNotMatch(css, /grid-auto-rows: minmax\(62px, auto\)/, '大屏不得强制放大测点行高挤压关键5项')
assert.match(css, /grid-auto-rows: minmax\(46px, auto\)/)
assert.match(css, /--rt-scenario-bottom: max\(38px, env\(safe-area-inset-bottom\)\); --rt-scenario-height: 160px; --rt-hud-top: 116px/)
renderer.render(null, root)
renderer.render(null, overlay)
console.log('通过：ScenarioPanel / HydroGaugeOverlay 真实 SFC 模板静态编译、reservoir.css 编译；旧 props 默认兼容、三预置与原事件、常显阶段/notice、进度边界、完成禁用继续、累计降雨/净流量趋势、叠层结束状态/可选按钮及无自动切镜头。未执行 build/server/browser/git；CSS 为静态检查，未验证像素布局。')
