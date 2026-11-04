<template>
    <section class="rt-phreatic" data-testid="phreatic-panel" aria-label="断面浸润线">
        <div class="rt-phreatic-head">
            <h3>断面浸润线</h3>
            <span class="rt-phreatic-name">{{ title }}</span>
        </div>
        <template v-if="payload.available">
            <svg class="rt-phreatic-chart" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="chartAria">
                <!-- 坝顶参考线 -->
                <line :x1="L" :x2="W - R" :y1="y(crest)" :y2="y(crest)" stroke="currentColor" stroke-opacity="0.4" stroke-dasharray="3 4" />
                <text :x="W - R" :y="y(crest) - 3" class="rt-phreatic-tick" text-anchor="end">坝顶 {{ crest.toFixed(1) }}</text>
                <!-- 设计浸润线：对比基准，虚线 -->
                <polyline :points="designPath" fill="none" stroke="#7aa6b8" stroke-width="1.4" stroke-dasharray="4 3" />
                <!-- 实测测压管水位连线 -->
                <polyline :points="waterPath" fill="none" stroke="#5fe3ff" stroke-width="1.8" stroke-linejoin="round" />
                <circle v-for="dot in dots" :key="dot.id" :cx="dot.x" :cy="dot.y" r="2.6" :fill="dot.tone === 'high' ? '#ff8787' : '#5fe3ff'" :data-tone="dot.tone" />
                <text :x="designLabel.x" :y="designLabel.y" class="rt-phreatic-tick" fill="#7aa6b8">设计浸润线</text>
            </svg>
            <ul class="rt-phreatic-rows">
                <li v-for="row in rows" :key="row.id" :data-testid="`phreatic-point-${row.id}`" :data-tone="row.tone">
                    <span>{{ row.name }}</span>
                    <b>{{ row.waterText }}</b>
                    <small v-if="row.deltaText">{{ row.deltaText }}</small>
                </li>
            </ul>
        </template>
        <p v-else class="rt-phreatic-empty" data-testid="phreatic-unavailable">{{ payload.reason || '该断面暂无法绘制浸润线' }}</p>
        <p class="rt-phreatic-foot">{{ payload.note }}</p>
    </section>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
    /** twin context.safety.sections 里该测点所在断面的 payload */
    payload: { type: Object, default: null },
})

const W = 232
const H = 104
const L = 4
const R = 4
const TOP = 12
const AXIS = 88

const crest = computed(() => Number(props.payload?.section?.crest_elevation) || 0)
const points = computed(() => (Array.isArray(props.payload?.points) ? props.payload.points : []))
const design = computed(() => {
    const raw = props.payload?.section?.design_phreatic
    return (Array.isArray(raw) ? raw : [])
        .map((point) => ({ offset: Number(point.offset_m), elevation: Number(point.elevation) }))
        .filter((point) => Number.isFinite(point.offset) && Number.isFinite(point.elevation))
        .sort((a, b) => a.offset - b.offset)
})

const maxOffset = computed(() => {
    const values = [
        ...points.value.map((point) => Number(point.offset_m)),
        ...design.value.map((point) => point.offset),
    ].filter((value) => Number.isFinite(value) && value > 0)
    return values.length ? Math.max(...values) : 1
})
// 纵轴基面取设计/实测最低点再留 1.5 m，坝顶在顶端；特征高程只差几米，不能从 0 起画。
const baseElevation = computed(() => {
    const values = [
        ...points.value.map((point) => Number(point.water_elevation)),
        ...design.value.map((point) => point.elevation),
    ].filter((value) => Number.isFinite(value))
    return values.length ? Math.min(...values) - 1.5 : 0
})

function x(offset) {
    return L + (Number(offset) / maxOffset.value) * (W - L - R)
}
function y(elevation) {
    const span = Math.max(0.1, crest.value - baseElevation.value)
    return TOP + (1 - (Number(elevation) - baseElevation.value) / span) * (AXIS - TOP)
}

const designPath = computed(() =>
    design.value.map((point) => `${x(point.offset).toFixed(1)},${y(point.elevation).toFixed(1)}`).join(' '))
const waterPath = computed(() =>
    points.value.map((point) => `${x(point.offset_m).toFixed(1)},${y(point.water_elevation).toFixed(1)}`).join(' '))
const dots = computed(() => points.value.map((point) => ({
    id: point.station_id,
    x: x(point.offset_m),
    y: y(point.water_elevation),
    tone: point.delta_m != null && Number(point.delta_m) > 0 ? 'high' : 'normal',
})))
// 「设计浸润线」文字标在设计线末端上方，避免与坝顶文字重叠
const designLabel = computed(() => {
    const last = design.value[design.value.length - 1]
    if (!last) return { x: W - R, y: AXIS - 2 }
    return { x: x(last.offset), y: y(last.elevation) - 5 }
})

const rows = computed(() => points.value.map((point) => {
    const delta = point.delta_m == null ? null : Number(point.delta_m)
    return {
        id: point.station_id,
        name: point.name,
        waterText: `${Number(point.water_elevation).toFixed(2)} m`,
        deltaText: delta === null
            ? ''
            : delta > 0
                ? `高于设计 ${delta.toFixed(2)} m`
                : `低于设计 ${Math.abs(delta).toFixed(2)} m`,
        tone: delta === null ? null : delta > 0 ? 'high' : 'normal',
    }
}))

const title = computed(() => props.payload?.section?.name || '')
const chartAria = computed(() => {
    const parts = points.value.map((point) => `${point.name} 管水位 ${point.water_elevation} 米`)
    return `断面浸润线剖面图：${parts.join('、') || '无可用测点'}`
})
</script>

<style scoped>
.rt-phreatic { margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(179, 206, 207, .14); color: #d7e6ea; font: 12px/1.45 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-phreatic *, .rt-phreatic *::before, .rt-phreatic *::after { box-sizing: border-box; }
.rt-phreatic-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.rt-phreatic-head h3 { margin: 0; flex: none; font-size: 11px; letter-spacing: .05em; color: #a3b6bb; font-weight: 600; }
.rt-phreatic-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #7e9199; font-size: 10px; }
.rt-phreatic-chart { display: block; width: 100%; margin-top: 3px; color: #6f838a; overflow: visible; }
.rt-phreatic-tick { font-size: 9px; fill: #8fa5ad; }
.rt-phreatic-rows { margin: 4px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.rt-phreatic-rows li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 7px; font-size: 11px; color: #a3b6bb; }
.rt-phreatic-rows li > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rt-phreatic-rows b { color: #d7f2ea; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rt-phreatic-rows small { color: #7e9199; font-size: 10px; white-space: nowrap; }
.rt-phreatic-rows li[data-tone='high'] b { color: #ff8787; }
.rt-phreatic-rows li[data-tone='high'] small { color: #ffb454; }
.rt-phreatic-empty { margin: 6px 0 0; color: #7e9199; font-size: 11px; }
.rt-phreatic-foot { margin: 6px 0 0; color: #7e9199; font-size: 10px; }
</style>
