<template>
    <section class="rt-gate" data-testid="gate-panel" aria-label="闸门开度">
        <div class="rt-gate-head">
            <h3>闸门开度</h3>
            <span class="rt-gate-no">{{ current.gateNo ? `${current.gateNo} 号孔` : '' }}</span>
        </div>
        <div class="rt-gate-body">
            <!-- 开度标尺：0 点（全关）在下，最大开度在上，填充高度即当前开度。
                 单位跟测站走（% 或 m），量程来自测站配置，未配置时不编造。 -->
            <svg class="rt-gauge" :viewBox="`0 0 ${GW} ${GH}`" role="img" :aria-label="gaugeAria">
                <rect :x="GX" :y="GY" :width="GW2" :height="GH2" fill="rgba(95,227,255,.08)" stroke="currentColor" stroke-opacity="0.35" rx="3" />
                <rect v-if="fillH > 0" :x="GX" :y="GY + GH2 - fillH" :width="GW2" :height="fillH" fill="#5fe3ff" fill-opacity="0.55" rx="3" />
                <text :x="GX + GW2 + 6" :y="GY + 9" class="rt-gauge-tick">最大 {{ maxText }}</text>
                <text :x="GX + GW2 + 6" :y="GY + GH2 / 2 + 3" class="rt-gauge-tick">{{ midText }}</text>
                <text :x="GX + GW2 + 6" :y="GY + GH2 - 3" class="rt-gauge-tick">0 点（全关）</text>
            </svg>
            <div class="rt-gate-now">
                <b data-testid="gate-opening">{{ current.text }}</b>
                <span>{{ current.unit }}</span>
                <small>当前开度</small>
            </div>
        </div>
        <ul class="rt-gate-rows" data-testid="gate-rows">
            <li v-for="row in gates" :key="row.key" :data-tone="row.isCurrent ? 'current' : null">
                <span>{{ row.label }}</span>
                <b>{{ row.text }} {{ row.unit }}</b>
            </li>
            <li data-testid="gate-flow" :data-tone="flow ? null : 'missing'">
                <span>出库流量（合计）</span>
                <b v-if="flow">{{ flow.text }} {{ flow.unit }}</b>
                <b v-else class="is-muted">未接入</b>
            </li>
        </ul>
        <p class="rt-gate-foot">开度量程与 0 点取自测站配置；出库流量来自流量测站，未配置流量站时不做折算。</p>
    </section>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
    payload: { type: Object, default: null },
})

const GW = 96
const GH = 96
const GX = 6
const GY = 4
const GW2 = 22
const GH2 = GH - 8

const current = computed(() => props.payload?.current || { text: '—', unit: '%' })
const min = computed(() => Number(props.payload?.current?.rangeMin ?? 0))
const max = computed(() => {
    const value = Number(props.payload?.current?.rangeMax)
    return Number.isFinite(value) && value > min.value ? value : 100
})
const value = computed(() => {
    const parsed = Number(String(current.value.text).replace(/[^0-9.\-]/g, ''))
    return Number.isFinite(parsed) ? Math.min(Math.max(parsed, min.value), max.value) : min.value
})
const fillH = computed(() => ((value.value - min.value) / (max.value - min.value)) * GH2)
const maxText = computed(() => `${formatNum(max.value)} ${current.value.unit}`)
const midText = computed(() => `${formatNum((min.value + max.value) / 2)}`)
const gaugeAria = computed(() => `闸门开度标尺：0 点全关到最大开度 ${maxText.value}，当前 ${current.value.text} ${current.value.unit}`)

const gates = computed(() => (Array.isArray(props.payload?.gates) ? props.payload.gates : []))
const flow = computed(() => props.payload?.flow || null)

function formatNum(value) {
    return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 1 })
}
</script>

<style scoped>
.rt-gate { margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(179, 206, 207, .14); color: #d7e6ea; font: 12px/1.45 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-gate *, .rt-gate *::before, .rt-gate *::after { box-sizing: border-box; }
.rt-gate-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.rt-gate-head h3 { margin: 0; flex: none; font-size: 11px; letter-spacing: .05em; color: #a3b6bb; font-weight: 600; }
.rt-gate-no { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #7e9199; font-size: 10px; }
.rt-gate-body { display: flex; align-items: center; gap: 12px; margin-top: 4px; }
.rt-gauge { flex: none; width: 96px; height: 96px; color: #6f838a; }
.rt-gauge-tick { font-size: 9px; fill: #8fa5ad; }
.rt-gate-now { display: flex; flex-direction: column; min-width: 0; }
.rt-gate-now b { color: #e8f8ff; font-size: 22px; font-variant-numeric: tabular-nums; line-height: 1.1; }
.rt-gate-now span { color: #b5ddcf; font-size: 11px; }
.rt-gate-now small { color: #7e9199; font-size: 10px; }
.rt-gate-rows { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.rt-gate-rows li { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11px; color: #a3b6bb; }
.rt-gate-rows li > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rt-gate-rows b { color: #d7f2ea; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rt-gate-rows li[data-tone='current'] b { color: #5fe3ff; }
.rt-gate-rows li[data-tone='missing'] b { color: #7e9199; }
.rt-gate-rows .is-muted { color: #7e9199; }
.rt-gate-foot { margin: 6px 0 0; color: #7e9199; font-size: 10px; }
</style>
