<template>
    <details class="rt-panel rt-sandbox" data-testid="sandbox-panel" :open="open" @toggle="open = $event.target.open">
        <summary class="rt-panel-head">
            <div>
                <h2>闸门控制沙盘</h2>
                <p>目标水位 → 开度 → 水位（只推演）</p>
            </div>
            <span class="rt-small-badge" :data-tone="state.playing ? 'warn' : 'normal'">{{ statusText }}</span>
        </summary>
        <div class="rt-sandbox-body">
            <div class="rt-sandbox-form">
                <label class="rt-field">目标水位（m）
                    <input v-model="form.targetLevel" type="number" step="0.1" aria-label="目标水位" />
                </label>
                <label class="rt-field">时长
                    <select v-model="form.duration">
                        <option :value="30">30 分钟</option>
                        <option :value="60">60 分钟</option>
                        <option :value="120">120 分钟</option>
                        <option :value="180">180 分钟</option>
                    </select>
                </label>
                <label class="rt-field">方式
                    <select v-model="form.mode">
                        <option value="closed">闭环（自动调节开度）</option>
                        <option value="fixed">定开度（验证固定开度）</option>
                    </select>
                </label>
                <label v-if="form.mode === 'fixed'" class="rt-field">开度（%）
                    <input v-model="form.opening" type="number" min="0" max="100" step="5" aria-label="固定开度" />
                </label>
                <label class="rt-field">入库（m³/s，留空自动反推）
                    <input v-model="form.inflow" type="number" min="0" step="1" placeholder="自动反推" aria-label="入库流量" />
                </label>
            </div>
            <div class="rt-sandbox-actions">
                <button type="button" class="rt-btn" data-testid="sandbox-start" :disabled="state.loading || state.playing" @click="start">{{ state.data ? '重新演练' : '开始演练' }}</button>
                <button type="button" class="rt-btn" data-testid="sandbox-toggle" :disabled="!state.data?.configured || state.loading" @click="$emit('toggle')">{{ state.playing ? '暂停' : '播放' }}</button>
                <button type="button" class="rt-btn" data-testid="sandbox-stop" :disabled="!state.active && !state.data" @click="$emit('stop')">恢复实时</button>
            </div>
            <p v-if="state.loading" class="rt-sandbox-status">正在按库容曲线与水位—流量曲线推演…</p>
            <p v-if="state.error" class="rt-sandbox-error" role="alert">{{ state.error }}</p>

            <template v-if="state.data">
                <p v-if="!state.data.configured" class="rt-sandbox-error" data-testid="sandbox-unavailable">{{ state.data.reason }}</p>
                <template v-else>
                    <dl class="rt-sandbox-summary">
                        <div class="rt-summary-wide"><dt>当前帧</dt><dd>{{ frameText }}</dd></div>
                        <div><dt>推演峰值</dt><dd :data-tone="state.data.summary.over_flood_limit ? 'warn' : 'normal'">{{ state.data.summary.peak_level_m }} m</dd></div>
                        <div><dt>入库 / 最大泄流</dt><dd>{{ state.data.scenario.inflow_m3s }} / {{ state.data.scenario.max_outflow_m3s }} m³/s</dd></div>
                        <div><dt>达标时刻</dt><dd>{{ state.data.summary.reached_target_min == null ? '未达目标' : `${state.data.summary.reached_target_min} min` }}</dd></div>
                    </dl>
                    <svg class="rt-sandbox-chart" viewBox="0 0 100 36" preserveAspectRatio="none" role="img" :aria-label="chartLabel">
                        <polyline :points="levelPoints" fill="none" stroke="#5fe3ff" stroke-width="1.2" vector-effect="non-scaling-stroke" />
                        <polyline :points="openingPoints" fill="none" stroke="#ffd166" stroke-width="1" stroke-dasharray="2 2" vector-effect="non-scaling-stroke" />
                    </svg>
                    <p class="rt-sandbox-legend"><b data-tone="level">水位</b> · <b data-tone="gate">开度</b>（虚线），横轴为演练分钟</p>
                    <ul class="rt-flood-warnings">
                        <li v-for="warning in state.data.warnings || []" :key="warning">{{ warning }}</li>
                    </ul>
                </template>
                <p class="rt-sandbox-note">{{ state.data.decision_note }}</p>
            </template>
            <p v-else class="rt-sandbox-note">沙盘只做水量平衡与比例积分控制推演：不生成调度指令、不下发闸门、不写监测主链。开度饱和、入库大于泄流能力时会直接给出结论。</p>
        </div>
    </details>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'

const props = defineProps({
    state: { type: Object, required: true },
    level: { type: Number, default: null },
    floodLimit: { type: Number, default: null },
})
const emit = defineEmits(['start', 'toggle', 'stop'])
const open = ref(false)
const form = reactive({
    targetLevel: '',
    duration: 60,
    mode: 'closed',
    opening: 50,
    inflow: '',
})

// 目标水位默认取当前水位减 0.3 m，用户不必先知道该填多少。
watch(
    () => props.level,
    (value) => {
        if (!form.targetLevel && Number.isFinite(Number(value))) form.targetLevel = (Number(value) - 0.3).toFixed(1)
    },
    { immediate: true },
)

const statusText = computed(() => {
    if (props.state.loading) return '推演中'
    if (props.state.playing) return '沙盘运行'
    if (props.state.active) return '已暂停'
    if (props.state.data) return '未下发'
    return '未开始'
})
const frame = computed(() => {
    const steps = props.state.data?.steps || []
    return steps[Math.min(props.state.index || 0, Math.max(steps.length - 1, 0))] || null
})
const frameText = computed(() => {
    const step = frame.value
    if (!step) return '—'
    return `${step.level_m} m · 开度 ${step.opening_pct}% · 出库 ${step.outflow_m3s} m³/s`
})
const chartLabel = computed(() => `水位与开度过程线：${props.state.data?.steps?.length || 0} 个分钟步长`)

function scale(points, accessor) {
    if (!points.length) return ''
    const values = points.map(accessor).filter((value) => Number.isFinite(value))
    const min = Math.min(...values)
    const max = Math.max(...values)
    const span = max - min || 1
    return points
        .map((point, index) => {
            const x = (index / Math.max(points.length - 1, 1)) * 100
            const y = 34 - ((accessor(point) - min) / span) * 30
            return `${x.toFixed(2)},${y.toFixed(2)}`
        })
        .join(' ')
}
const levelPoints = computed(() => scale(props.state.data?.steps || [], (step) => step.level_m))
const openingPoints = computed(() => scale(props.state.data?.steps || [], (step) => step.opening_pct))

function start() {
    const target = Number(form.targetLevel)
    if (!Number.isFinite(target)) return
    emit('start', {
        targetLevel: target,
        durationMin: Number(form.duration) || 60,
        mode: form.mode,
        opening: Number.isFinite(Number(form.opening)) && form.opening !== '' ? Number(form.opening) : null,
        inflow: Number.isFinite(Number(form.inflow)) && form.inflow !== '' ? Number(form.inflow) : null,
    })
}
</script>
