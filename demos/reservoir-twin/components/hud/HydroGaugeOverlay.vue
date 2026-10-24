<template>
    <aside v-if="visible" class="rt-hydro-gauge rt-panel" data-testid="hydro-gauge-overlay" :data-trend="safeTrend" :aria-label="`${label}演示读数`">
        <div class="rt-hydro-gauge-heading"><b data-testid="gauge-label">{{ label }}</b><span>{{ playbackLabel }} · 当前{{ trendLabel }}</span></div>
        <p v-if="phaseLabel" class="rt-hydro-gauge-phase">{{ phaseLabel }}</p>
        <dl class="rt-hydro-gauge-values">
            <div><dt>起始 m</dt><dd data-testid="gauge-start-level">{{ format(startLevel) }}</dd></div>
            <div><dt>当前 m</dt><dd data-testid="gauge-level">{{ format(level) }}</dd></div>
            <div><dt>较起点 m</dt><dd data-testid="gauge-level-change">{{ changeLabel }}</dd></div>
        </dl>
        <div class="rt-hydro-gauge-foot"><small>峰值 {{ format(peakLevel) }} m · {{ sourceNote }}</small><button v-if="onViewGate" type="button" class="rt-btn" data-testid="view-gate" @click="$emit('view-gate')">看闸门</button></div>
    </aside>
</template>

<script setup>
import { computed } from 'vue'
// 挂在 rt-canvas 内；父级按选中的 level / tailwater 传入 visible 和对应读数。
// 不持有相机状态，也不会随阶段或 playing 自动请求切换视角。
const props = defineProps({
    label: { type: String, default: '上游水尺' },
    sourceNote: { type: String, default: '示意非实测' },
    level: { type: Number, default: null },
    startLevel: { type: Number, default: null },
    peakLevel: { type: Number, default: null },
    trend: { type: String, default: 'steady' },
    phaseLabel: { type: String, default: '' },
    playing: { type: Boolean, default: false },
    visible: { type: Boolean, default: false },
    // Vue 会将父级的 @view-gate 同时作为此可选监听器 prop，用于隐藏未接线按钮。
    onViewGate: { type: Function, default: null },
})
defineEmits(['view-gate'])
const safeTrend = computed(() => ['rising', 'falling', 'steady'].includes(props.trend) ? props.trend : 'steady')
const trendLabel = computed(() => ({ rising: '上涨', falling: '回落', steady: '平稳' })[safeTrend.value])
// 保持既有 props 接口，父级用完成阶段文案表明演示已结束。
const playbackLabel = computed(() => /完成|结束|边界停止/.test(props.phaseLabel) ? '已结束' : props.playing ? '进行中' : '已暂停')
const changeLabel = computed(() => {
    if (!Number.isFinite(props.level) || !Number.isFinite(props.startLevel)) return '—'
    const change = Number((props.level - props.startLevel).toFixed(2))
    return `${change > 0 ? '+' : ''}${(change === 0 ? 0 : change).toFixed(2)}`
})
function format(value) {
    return Number.isFinite(value) ? value.toFixed(2) : '—'
}
</script>
