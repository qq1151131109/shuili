<template>
    <section class="rt-scenario rt-panel" data-testid="scenario-panel" :data-expanded="expanded" aria-labelledby="rt-scenario-title">
        <div class="rt-scenario-toolbar">
            <div class="rt-scenario-heading"><h2 id="rt-scenario-title">情景演示</h2><span class="rt-small-badge">{{ dirty ? '自定义情景 · 示意非实测' : '示意非实测' }}</span></div>
            <div class="rt-presets" role="group" aria-label="载入演示情景">
                <button v-for="preset in presets" :key="preset.id" type="button" class="rt-btn" :data-testid="`preset-${preset.id}`" :aria-pressed="selectedMode === preset.id" :class="{ 'is-active': selectedMode === preset.id }" @click="$emit('preset', preset.id)">{{ preset.label }}</button>
            </div>
            <div class="rt-scenario-actions">
                <button type="button" class="rt-btn rt-play" data-testid="toggle-simulation" :aria-pressed="playing" :disabled="demo.completed" @click="$emit('toggle-play')">{{ playing ? '暂停' : '继续' }}</button>
                <button type="button" class="rt-btn" data-testid="reset-baseline" @click="$emit('reset')">恢复起点</button>
                <button ref="expandButton" type="button" class="rt-btn rt-expand" data-testid="toggle-scenario" :aria-expanded="expanded" aria-controls="rt-scenario-controls" @click="expanded = !expanded">{{ expanded ? '收起参数' : '展开参数' }} <span aria-hidden="true">{{ expanded ? '−' : '+' }}</span></button>
            </div>
        </div>
        <div class="rt-summary" data-testid="scenario-summary">
            <div class="rt-stat"><span>起始</span><b data-testid="readout-start-level">{{ format(startLevel, 2) }}<small>m</small></b></div>
            <div class="rt-stat"><span>当前</span><b data-testid="readout-level">{{ format(readouts.level, 2) }}<small>m</small></b></div>
            <div class="rt-stat"><span>较起点</span><b data-testid="readout-level-change">{{ signed(levelChange, 2) }}<small>m</small></b></div>
            <div class="rt-stat"><span>雨强</span><b data-testid="readout-rain">{{ format(readouts.rain, 1) }}<small>mm/h</small></b></div>
            <div class="rt-stat"><span>累计</span><b data-testid="readout-accumulated-rain">{{ format(readouts.accumulatedRain ?? 0, 1) }}<small>mm</small></b></div>
            <div class="rt-stat rt-flow-stat"><span>入库 / 下泄</span><b><span data-testid="readout-inflow">{{ format(scenario.inflow) }}</span><i>/</i><span data-testid="readout-discharge">{{ format(readouts.discharge) }}</span><small>m³/s</small></b></div>
            <div class="rt-stat"><span>净流量</span><b data-testid="readout-net-flow">{{ signed(readouts.netFlow) }}<small>m³/s</small></b></div>
        </div>
        <div class="rt-scenario-status">
            <div class="rt-demo-progress">
                <span class="rt-demo-phase" data-testid="demo-phase" :data-phase="demo.phase || 'idle'" :class="{ 'is-playing': playing }">{{ phaseLabel }} · {{ playbackLabel }}</span>
                <span class="rt-current-trend" data-testid="readout-trend" :data-trend="trend">当前{{ trendLabel }}</span>
                <progress data-testid="demo-progress" :value="progress" max="1" :aria-label="`情景进度 ${progressPercent}%`"></progress><span>{{ progressPercent }}%</span>
            </div>
            <p class="rt-scenario-notice" role="status" data-testid="scenario-notice">{{ notice || '简化降雨来水演示 · 示意非实测；净流量为负时水位回落。' }}</p>
            <small data-testid="simulation-elapsed">情景 {{ format(elapsed / 60, 1) }} min</small>
        </div>
        <div v-show="expanded" id="rt-scenario-controls" class="rt-scenario-drawer" @keydown.esc.stop="collapse">
            <div class="rt-controls">
                <div class="rt-control">
                    <label for="rt-level-input">手动设定起始水位 <b>{{ scenario.levelTarget.toFixed(1) }} <small>m</small></b></label>
                    <input id="rt-level-input" name="levelTarget" data-testid="slider-level" type="range" :value="scenario.levelTarget" min="168" max="190" step="0.1" aria-describedby="rt-level-hint" @input="$emit('update', 'levelTarget', Number($event.target.value))" />
                    <small id="rt-level-hint">即时设定并重置过程线 · 汛限 185 m</small>
                </div>
                <div class="rt-control">
                    <label for="rt-gate-input">闸门开度 <b>{{ scenario.gate.toFixed(0) }} <small>%</small></b></label>
                    <input id="rt-gate-input" name="gate" data-testid="slider-gate" type="range" :value="scenario.gate" min="0" max="100" step="1" aria-describedby="rt-gate-hint" @input="$emit('update', 'gate', Number($event.target.value))" />
                    <small id="rt-gate-hint">调节下泄；净流量（入库 − 下泄）为负时水位才会回落</small>
                </div>
                <div class="rt-control">
                    <label for="rt-inflow-input">入库流量 <b>{{ scenario.inflow.toFixed(0) }} <small>m³/s</small></b></label>
                    <input id="rt-inflow-input" name="inflow" data-testid="slider-inflow" type="range" :value="scenario.inflow" min="0" max="800" step="10" aria-describedby="rt-inflow-hint" @input="$emit('update', 'inflow', Number($event.target.value))" />
                    <small id="rt-inflow-hint">继续推演后，净流量持续影响水位</small>
                </div>
            </div>
            <div class="rt-calculation-note"><span>简化降雨来水演示 · 示意非实测。净流量 = 入库 − 下泄，正值涨水，负值退水。</span><span>闸门 <b data-testid="readout-gate">{{ format(scenario.gate) }}%</b> · 库容估算 {{ format(readouts.volume) }} 万m³</span></div>
        </div>
    </section>
</template>

<script setup>
import { computed, ref } from 'vue'
const props = defineProps({
    scenario: { type: Object, required: true },
    readouts: { type: Object, required: true },
    dirty: { type: Boolean, default: false },
    playing: { type: Boolean, default: false },
    elapsed: { type: Number, default: 0 },
    activePreset: { type: String, default: '' },
    notice: { type: String, default: '' },
    // progress 为 0–1；rate 为情景秒 / 实秒，计时由上游推演负责。
    demo: { type: Object, default: () => ({ mode: '', phase: 'idle', phaseLabel: '', progress: 0, completed: false, rate: 300, startLevel: null, peakLevel: null }) },
})
defineEmits(['update', 'reset', 'preset', 'toggle-play'])
const expanded = ref(false)
const expandButton = ref(null)
const presets = [{ id: 'rain', label: '降雨涨水' }, { id: 'release', label: '开闸退水' }, { id: 'full', label: '完整演示' }]
const selectedMode = computed(() => props.demo.mode || props.activePreset)
const startLevel = computed(() => Number.isFinite(props.demo.startLevel) ? props.demo.startLevel : props.scenario.levelTarget)
const levelChange = computed(() => Number.isFinite(props.readouts.levelChange) ? props.readouts.levelChange : props.readouts.level - startLevel.value)
// 趋势来自当下净流量，不能用相对起点的累计涨落判断。
const trend = computed(() => ['rising', 'falling', 'steady'].includes(props.readouts.trend) ? props.readouts.trend : props.readouts.netFlow > 0 ? 'rising' : props.readouts.netFlow < 0 ? 'falling' : 'steady')
const trendLabel = computed(() => ({ rising: '上涨', falling: '回落', steady: '平稳' })[trend.value])
const phaseLabel = computed(() => props.demo.phaseLabel || (props.demo.completed ? '演示完成' : '待演示'))
const playbackLabel = computed(() => props.demo.completed ? '已完成' : props.playing ? '进行中' : '已暂停')
const progress = computed(() => props.demo.completed ? 1 : Math.min(1, Math.max(0, Number.isFinite(props.demo.progress) ? props.demo.progress : 0)))
const progressPercent = computed(() => Math.round(progress.value * 100))
function format(value, digits = 0) {
    return Number.isFinite(value) ? value.toFixed(digits) : '—'
}
function signed(value, digits = 0) {
    if (!Number.isFinite(value)) return '—'
    const rounded = Number(value.toFixed(digits))
    return `${rounded > 0 ? '+' : ''}${(rounded === 0 ? 0 : rounded).toFixed(digits)}`
}
function collapse() {
    expanded.value = false
    expandButton.value?.focus()
}
</script>
