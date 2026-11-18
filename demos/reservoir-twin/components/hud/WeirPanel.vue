<template>
    <section class="rt-weir" data-testid="weir-panel" aria-label="量水堰">
        <div class="rt-weir-head">
            <h3>量水堰</h3>
            <span class="rt-weir-name">{{ payload?.weir?.name || '坝后量水堰' }}</span>
            <b class="rt-weir-value" data-testid="weir-flow">{{ flowText }}<small>L/s</small></b>
        </div>
        <template v-if="payload?.configured">
            <div class="rt-weir-body">
                <svg class="rt-weir-svg" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="ariaLabel">
                    <!-- 侧视示意：堰顶固定在框中上部，水头按 220 px/m 放大，几厘米也看得见 -->
                    <rect :x="CH_X" :y="CH_Y" :width="CH_W" :height="CH_H" fill="rgba(95,227,255,.05)" stroke="currentColor" stroke-opacity=".28" rx="2" />
                    <rect :x="CH_X" :y="waterY" :width="PLATE_X - CH_X" :height="CH_Y + CH_H - waterY" fill="#5fe3ff" fill-opacity=".22" />
                    <line :x1="PLATE_X" :x2="PLATE_X" :y1="CH_Y" :y2="CH_Y + CH_H" stroke="#b8d3da" stroke-width="2" />
                    <path v-if="notch" :d="notch" fill="#0d1c24" stroke="#b8d3da" stroke-width="1.4" />
                    <line :x1="CH_X" :x2="CH_X + CH_W" :y1="CREST_Y" :y2="CREST_Y" stroke="#ffb454" stroke-opacity=".8" stroke-dasharray="2 3" />
                    <line v-if="thresholdY != null" :x1="CH_X" :x2="CH_X + CH_W" :y1="thresholdY" :y2="thresholdY" stroke="#ff8787" stroke-opacity=".6" stroke-dasharray="3 3" />
                    <text :x="CH_X + CH_W + 4" :y="CREST_Y + 3" class="rt-weir-tick" fill="#ffb454">堰顶 {{ formatM(crest) }}</text>
                    <text v-if="level != null" :x="CH_X + CH_W + 4" :y="waterY + 3" class="rt-weir-tick" fill="#5fe3ff">当前 {{ formatM(level) }}</text>
                    <text v-if="thresholdY != null" :x="CH_X + CH_W + 4" :y="thresholdY + 3" class="rt-weir-tick" fill="#ff8787">阈值 {{ formatHead(thresholdHead) }}</text>
                </svg>
            </div>
            <dl class="rt-weir-meta">
                <div><dt>计算渗流量</dt><dd>{{ flowText }} L/s</dd></div>
                <div><dt>堰型</dt><dd>{{ weirTypeText }}</dd></div>
                <div><dt>堰顶高程</dt><dd>{{ formatM(crest) }}</dd></div>
                <div><dt>堰上水头</dt><dd data-testid="weir-head">{{ formatHead(payload.head_m) }}</dd></div>
                <div v-if="payload.measured_flow_ls != null"><dt>实测渗流量</dt><dd>{{ formatNum(payload.measured_flow_ls) }} L/s</dd></div>
                <div v-if="thresholdText"><dt>预警阈值</dt><dd data-testid="weir-threshold">{{ thresholdText }}</dd></div>
                <div><dt>率定状态</dt><dd :data-tone="payload.weir.calibrated ? null : 'warn'">{{ payload.weir.calibrated ? '已率定' : '未现场率定' }}</dd></div>
            </dl>
        </template>
        <p v-else class="rt-weir-empty" data-testid="weir-unavailable">{{ payload?.reason || '未配置量水堰' }}</p>
        <p class="rt-weir-foot">{{ payload?.note }}</p>
    </section>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
    payload: { type: Object, default: null },
})

const W = 232
const H = 120
const CH_X = 10
const CH_Y = 16
const CH_W = 120
const CH_H = 86
const PLATE_X = CH_X + CH_W - 30

const crest = computed(() => Number(props.payload?.weir?.crest_elevation))
const level = computed(() => {
    const value = Number(props.payload?.level_m)
    return Number.isFinite(value) ? value : null
})
const head = computed(() => {
    const value = Number(props.payload?.head_m)
    return Number.isFinite(value) ? Math.max(0, value) : 0
})
const thresholdHead = computed(() => {
    const value = Number(props.payload?.threshold?.head_m)
    return Number.isFinite(value) ? Math.max(0, value) : null
})
// 侧视示意：堰顶固定在框中上部，水头按放大比例画（0.1 m ≈ 22 px）
const CREST_Y = CH_Y + 30
const HEAD_SCALE = 220
const waterY = computed(() => Math.min(CH_Y + CH_H, CREST_Y - head.value * HEAD_SCALE))
const thresholdY = computed(() => thresholdHead.value == null ? null : Math.max(CH_Y, CREST_Y - thresholdHead.value * HEAD_SCALE))
const crestY = computed(() => CREST_Y)
const notch = computed(() => {
    const type = (props.payload?.weir?.weir_type || '').toLowerCase()
    const top = crestY.value
    if (type === 'v90') {
        const half = 9
        const depth = 16
        return `M${PLATE_X - half} ${top} L${PLATE_X} ${top + depth} L${PLATE_X + half} ${top} Z`
    }
    if (type === 'rect') {
        const half = 12
        const depth = 12
        return `M${PLATE_X - half} ${top} L${PLATE_X - half} ${top + depth} L${PLATE_X + half} ${top + depth} L${PLATE_X + half} ${top} Z`
    }
    return null
})

const flowText = computed(() => {
    const value = Number(props.payload?.flow_ls)
    return Number.isFinite(value) ? value.toFixed(2) : '—'
})
const weirTypeText = computed(() => {
    const type = (props.payload?.weir?.weir_type || '').toLowerCase()
    return type === 'v90' ? '90° 三角堰' : type === 'rect' ? `矩形堰 · 宽 ${formatM(props.payload?.weir?.notch_width_m)}` : '未配置'
})
const thresholdText = computed(() => {
    const threshold = props.payload?.threshold
    if (!threshold) return ''
    if (threshold.metric === 'weir_head') return `${formatM(threshold.value)}（对应 ${formatNum(threshold.flow_ls)} L/s）`
    return `${formatNum(threshold.value)} L/s`
})
const ariaLabel = computed(() => `量水堰示意：堰顶 ${formatM(crest.value)}，当前堰上水位 ${formatM(level.value)}，计算渗流量 ${flowText.value} 升每秒`)

function formatM(value) {
    const number = Number(value)
    return Number.isFinite(number) ? `${number.toFixed(2)} m` : '—'
}
function formatHead(value) {
    const number = Number(value)
    return Number.isFinite(number) ? `${number.toFixed(3)} m` : '—'
}
function formatNum(value) {
    const number = Number(value)
    return Number.isFinite(number) ? number.toFixed(2) : '—'
}
</script>

<style scoped>
.rt-weir { margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(179, 206, 207, .14); color: #d7e6ea; font: 12px/1.45 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-weir *, .rt-weir *::before, .rt-weir *::after { box-sizing: border-box; }
.rt-weir-head { display: flex; align-items: baseline; gap: 8px; }
.rt-weir-head h3 { margin: 0; font-size: 11px; letter-spacing: .05em; color: #a3b6bb; font-weight: 600; }
.rt-weir-name { color: #7e9199; font-size: 10px; }
.rt-weir-value { margin-left: auto; font-size: 22px; font-weight: 500; line-height: 1; color: #d7f2ea; font-variant-numeric: tabular-nums; }
.rt-weir-value small { margin-left: 2px; font-size: 10px; color: #8fa5ad; font-weight: 400; }
.rt-weir-body { margin-top: 2px; }
.rt-weir-svg { display: block; width: 100%; overflow: visible; }
.rt-weir-tick { font-size: 8.5px; fill: #8fa5ad; font-variant-numeric: tabular-nums; }
.rt-weir-meta { display: grid; gap: 3px; margin: 6px 0 0; padding: 6px 0 0; border-top: 1px dashed rgba(179, 206, 207, .12); }
.rt-weir-meta > div { display: flex; justify-content: space-between; gap: 8px; font-size: 10px; }
.rt-weir-meta dt { color: #7e9199; }
.rt-weir-meta dd { margin: 0; color: #d7f2ea; font-variant-numeric: tabular-nums; }
.rt-weir-meta dd[data-tone='warn'] { color: #ddbc86; }
.rt-weir-empty { margin: 6px 0 0; color: #7e9199; font-size: 11px; }
.rt-weir-foot { margin: 6px 0 0; color: #7e9199; font-size: 10px; }
</style>
