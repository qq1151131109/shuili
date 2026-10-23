<template>
    <section class="rt-scenario rt-panel" data-testid="scenario-panel" :data-expanded="expanded" aria-labelledby="rt-scenario-title">
        <div class="rt-scenario-toolbar">
            <div class="rt-scenario-heading"><h2 id="rt-scenario-title">情景演示</h2><span class="rt-small-badge">{{ dirty ? '自定义 / 预置情景' : '基准快照' }}</span></div>
            <div class="rt-presets" role="group" aria-label="载入演示情景">
                <button v-for="preset in presets" :key="preset.id" type="button" class="rt-btn" :data-testid="`preset-${preset.id}`" :aria-pressed="activePreset === preset.id" :class="{ 'is-active': activePreset === preset.id }" @click="$emit('preset', preset.id)">{{ preset.label }}</button>
            </div>
            <div class="rt-scenario-actions">
                <button type="button" class="rt-btn rt-play" data-testid="toggle-simulation" :aria-pressed="playing" @click="$emit('toggle-play')">{{ playing ? '暂停推演' : '播放推演' }}</button>
                <button type="button" class="rt-btn" data-testid="reset-baseline" @click="$emit('reset')">恢复基准</button>
                <button ref="expandButton" type="button" class="rt-btn rt-expand" data-testid="toggle-scenario" :aria-expanded="expanded" aria-controls="rt-scenario-controls" @click="expanded = !expanded">{{ expanded ? '收起参数' : '展开参数' }} <span aria-hidden="true">{{ expanded ? '−' : '+' }}</span></button>
            </div>
        </div>
        <div class="rt-summary" data-testid="scenario-summary">
            <div class="rt-stat"><span>库水位</span><b data-testid="readout-level">{{ readouts.level.toFixed(2) }}<small>m</small></b></div>
            <div class="rt-stat"><span>入库 / 下泄</span><b><span data-testid="readout-inflow">{{ scenario.inflow.toFixed(0) }}</span><i>/</i><span data-testid="readout-discharge">{{ readouts.discharge.toFixed(0) }}</span><small>m³/s</small></b></div>
            <div class="rt-stat"><span>闸门开度</span><b data-testid="readout-gate">{{ scenario.gate.toFixed(0) }}<small>%</small></b></div>
            <div class="rt-stat rt-volume-stat"><span>库容估算</span><b>{{ readouts.volume.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) }}<small>万m³</small></b></div>
            <div class="rt-simulation-state"><span :class="{ 'is-playing': playing }">{{ playing ? '演示计算中' : '演示计算暂停' }}</span><small data-testid="simulation-elapsed">情景 {{ elapsed / 60 }} min · 1 s = 1 min</small></div>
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
                    <small id="rt-gate-hint">联动 4 孔闸门、下泄估算与三维水流</small>
                </div>
                <div class="rt-control">
                    <label for="rt-inflow-input">入库流量 <b>{{ scenario.inflow.toFixed(0) }} <small>m³/s</small></b></label>
                    <input id="rt-inflow-input" name="inflow" data-testid="slider-inflow" type="range" :value="scenario.inflow" min="0" max="800" step="10" aria-describedby="rt-inflow-hint" @input="$emit('update', 'inflow', Number($event.target.value))" />
                    <small id="rt-inflow-hint">点击播放后，净入库量持续影响水位</small>
                </div>
            </div>
            <div class="rt-calculation-note"><span>简化水量平衡 ΔV =（入库 − 下泄）× Δt；库容曲线反算水位，雨量为固定情景值。</span><span>净入库 {{ readouts.netFlow >= 0 ? '+' : '' }}{{ readouts.netFlow.toFixed(0) }} m³/s · 雨量 {{ readouts.rain.toFixed(1) }} mm/h</span></div>
            <p class="rt-scenario-notice" role="status" data-testid="scenario-notice">{{ notice }}</p>
        </div>
    </section>
</template>

<script setup>
import { ref } from 'vue'
defineProps({
    scenario: { type: Object, required: true },
    readouts: { type: Object, required: true },
    dirty: { type: Boolean, default: false },
    playing: { type: Boolean, default: false },
    elapsed: { type: Number, default: 0 },
    activePreset: { type: String, default: 'routine' },
    notice: { type: String, default: '' },
})
defineEmits(['update', 'reset', 'preset', 'toggle-play'])
const expanded = ref(false)
const expandButton = ref(null)
const presets = [{ id: 'routine', label: '日常巡检' }, { id: 'storm', label: '暴雨预警' }, { id: 'release', label: '开闸泄洪' }]
function collapse() {
    expanded.value = false
    expandButton.value?.focus()
}
</script>
