<template>
    <aside class="rt-replay rt-timeline" data-testid="timeline-panel" :data-active="active" :data-playing="playing" aria-label="平台时间轴">
        <div class="rt-replay-head">
            <div>
                <h2>时间轴 · 过去 / 现在 / 预报</h2>
                <p>{{ spanLabel }} · {{ displayTime }} · 水位 {{ levelText }}</p>
            </div>
            <span class="rt-replay-badge" :data-active="active" :data-segment="segment">{{ segmentLabel }}</span>
        </div>
        <div class="rt-timeline-track">
            <div class="rt-timeline-band" aria-hidden="true">
                <span class="rt-timeline-history" :style="{ width: `${historyPercent}%` }" />
                <span v-if="hasForecast" class="rt-timeline-forecast" :style="{ left: `${historyPercent}%` }" />
                <span v-if="hasForecast" class="rt-timeline-now" :style="{ left: `${historyPercent}%` }" />
            </div>
            <input
                ref="rangeEl"
                data-testid="timeline-range"
                type="range"
                min="0"
                :max="Math.max(0, frames.length - 1)"
                step="1"
                :value="index"
                :disabled="frames.length < 2"
                :aria-valuetext="`${displayTime} ${levelText} ${segmentLabel}`"
                @input="seek"
            />
        </div>
        <div class="rt-replay-ticks" aria-hidden="true">
            <span>{{ startLabel }}</span>
            <span v-if="hasForecast" class="rt-timeline-legend"><i />现在<i class="is-forecast" />预报</span>
            <span>{{ endLabel }}</span>
        </div>
        <div class="rt-replay-actions">
            <button type="button" data-testid="timeline-toggle" :disabled="frames.length < 2" :aria-pressed="playing" @click="$emit('toggle')">{{ playing ? '暂停' : '播放' }}</button>
            <label>速度
                <select data-testid="timeline-speed" :value="speed" @change="updateSpeed">
                    <option :value="1">1×</option>
                    <option :value="2">2×</option>
                    <option :value="4">4×</option>
                    <option :value="8">8×</option>
                </select>
            </label>
            <button type="button" data-testid="timeline-live" :disabled="!active" @click="$emit('live')">回到实时</button>
        </div>
        <p class="rt-replay-note">{{ note }}</p>
    </aside>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { formatFrameTime, toneForLevel } from '../../common/timeline.js'

const props = defineProps({
    frames: { type: Array, default: () => [] },
    index: { type: Number, default: 0 },
    nowIndex: { type: Number, default: 0 },
    playing: { type: Boolean, default: false },
    speed: { type: Number, default: 2 },
    level: { type: Number, default: null },
    floodLimit: { type: Number, default: null },
    spanLabel: { type: String, default: '' },
    active: { type: Boolean, default: false },
    hasForecast: { type: Boolean, default: false },
    forecast: { type: Object, default: null },
})
const emit = defineEmits(['seek', 'toggle', 'live', 'update:speed'])

const rangeEl = ref(null)
// range 的 value 是 DOM 属性，max 从 0 变成实际帧数时浏览器会把值钳到 0；这里显式同步一次。
watch(
    () => [props.index, props.frames.length],
    () => {
        const el = rangeEl.value
        if (!el) return
        const next = String(props.index)
        if (el.value !== next) el.value = next
    },
    { flush: 'post' },
)

const current = computed(() => props.frames[props.index] || null)
const displayTime = computed(() => formatFrameTime(current.value?.ts))
const startLabel = computed(() => formatFrameTime(props.frames[0]?.ts))
const endLabel = computed(() => formatFrameTime(props.frames[props.frames.length - 1]?.ts))
const levelText = computed(() => (Number.isFinite(props.level) ? `${props.level.toFixed(2)} m` : '暂无'))
const tone = computed(() => toneForLevel(props.level, props.floodLimit))
const segment = computed(() => {
    const frame = current.value
    if (!frame) return 'none'
    if (frame.source === 'forecast') return 'forecast'
    if (props.index >= props.nowIndex) return 'live'
    return 'history'
})
const segmentLabel = computed(() => ({
    forecast: '预报帧',
    live: props.active ? '定位到实时' : '实时',
    history: '历史帧',
    none: '无数据',
}[segment.value]))
const historyPercent = computed(() => {
    const total = props.frames.length - 1
    if (total <= 0) return 100
    return Math.max(0, Math.min(100, (props.nowIndex / total) * 100))
})
const note = computed(() => {
    if (props.hasForecast) {
        const issued = props.forecast?.issued_at ? formatFrameTime(props.forecast.issued_at) : '未知'
        return `预报段来自 ${issued} 发布的预报留痕（${props.forecast?.rain_source || '雨量来源未记录'}）；非专业洪水预报，不得作为调度依据。`
    }
    if (props.forecast?.available) {
        return '最近一次预报的过程点全部落在实测数据之前，不进入未来段；历史帧按平台实际采集点排列，不插值、不补造缺测。'
    }
    const reason = props.forecast?.reason || '暂无预报留痕'
    return `当前只有实测过程线：${reason}。历史帧按平台实际采集点排列，不插值、不补造缺测。`
})
const toneLabel = computed(() => ({ danger: '超汛限', warn: '接近汛限', normal: '' }[tone.value] || ''))

function seek(event) {
    const value = Number(event.target.value)
    if (Number.isFinite(value)) emit('seek', Math.max(0, Math.min(props.frames.length - 1, Math.round(value))))
}
function updateSpeed(event) {
    const value = Number(event.target.value)
    if (Number.isFinite(value)) emit('update:speed', value)
}
</script>

<style scoped>
.rt-timeline { padding: 12px 14px; color: #e5eeed; border: 1px solid rgba(179, 206, 207, .25); border-radius: 12px; background: rgba(15, 30, 43, .96); box-shadow: 0 8px 24px rgba(5, 15, 23, .28); font: 12px/1.5 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-timeline *, .rt-timeline *::before, .rt-timeline *::after { box-sizing: border-box; }
.rt-timeline h2 { margin: 0; font-size: 13px; font-weight: 600; }
.rt-replay-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.rt-replay-head p { margin: 3px 0 0; color: #a3b6bb; font-size: 10px; }
.rt-replay-badge { flex: none; padding: 2px 7px; border-radius: 999px; color: #a3b6bb; border: 1px solid rgba(179, 206, 207, .25); font-size: 10px; }
.rt-replay-badge[data-active='true'] { color: #b5ddcf; border-color: #83bfae; background: #28483f; }
.rt-replay-ticks { display: flex; justify-content: space-between; padding: 0 3px; color: #a3b6bb; font-size: 10px; font-variant-numeric: tabular-nums; }
.rt-replay-actions { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.rt-replay-actions label { margin-left: auto; color: #a3b6bb; font-size: 10px; }
.rt-timeline button, .rt-timeline select { min-height: 34px; padding: 4px 9px; border: 1px solid rgba(179, 206, 207, .25); border-radius: 6px; background: #1b303e; color: #e5eeed; font: inherit; cursor: pointer; }
.rt-timeline button:hover:enabled { border-color: #83bfae; }
.rt-timeline button[aria-pressed='true'] { color: #b5ddcf; border-color: #83bfae; background: #28483f; }
.rt-timeline button:disabled { opacity: .45; cursor: not-allowed; }
.rt-timeline button:focus-visible, .rt-timeline select:focus-visible, .rt-timeline input:focus-visible { outline: 2px solid #83bfae; outline-offset: 3px; }
.rt-replay-note { margin: 7px 0 0; color: #a3b6bb; font-size: 10px; line-height: 1.6; }
.rt-timeline-track { position: relative; margin-top: 6px; }
.rt-timeline-band { position: absolute; left: 3px; right: 3px; top: 15px; height: 4px; border-radius: 999px; overflow: hidden; background: rgba(179, 206, 207, .18); pointer-events: none; }
.rt-timeline-history { position: absolute; left: 0; top: 0; bottom: 0; background: linear-gradient(90deg, rgba(131, 191, 174, .35), #83bfae); }
.rt-timeline-forecast { position: absolute; top: 0; bottom: 0; right: 0; background: repeating-linear-gradient(90deg, rgba(255, 180, 84, .75) 0 5px, rgba(255, 180, 84, .3) 5px 9px); }
.rt-timeline-now { position: absolute; top: -4px; width: 2px; height: 12px; margin-left: -1px; background: #e8f8ff; box-shadow: 0 0 6px rgba(232, 248, 255, .8); }
.rt-timeline input[type='range'] { position: relative; z-index: 1; display: block; width: 100%; min-height: 34px; margin: 0; background: transparent; accent-color: #83bfae; cursor: pointer; }
.rt-timeline input[type='range']:disabled { opacity: .45; cursor: not-allowed; }
.rt-timeline-legend { display: inline-flex; align-items: center; gap: 4px; }
.rt-timeline-legend i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; background: #83bfae; }
.rt-timeline-legend i.is-forecast { background: #ffb454; }
.rt-replay-badge[data-segment='forecast'] { color: #ffd7a3; border-color: #ffb454; background: #4a361d; }
.rt-replay-badge[data-segment='history'] { color: #cfe3ea; border-color: #7aa6b8; background: #24333d; }
.rt-root.rt-embedded .rt-timeline button, .rt-root.rt-embedded .rt-timeline select { min-height: 26px; }
.rt-root.rt-embedded .rt-timeline input[type='range'] { min-height: 22px; }
</style>
