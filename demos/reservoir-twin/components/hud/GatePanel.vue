<template>
    <section class="rt-gate" data-testid="gate-panel" aria-label="闸门开度与开度高程">
        <div class="rt-gate-head">
            <h3>闸门开度</h3>
            <span class="rt-gate-no">{{ active.gateNo ? `${active.gateNo} 号孔` : '' }}</span>
            <b class="rt-gate-value" data-testid="gate-opening">{{ active.text }}<small>{{ active.unit }}</small></b>
        </div>
        <div v-if="gateTabs.length > 1" class="rt-gate-tabs" role="tablist">
            <button v-for="tab in gateTabs" :key="tab.key" type="button" role="tab" class="rt-gate-tab" :class="{ 'is-active': tab.key === activeKey }" :aria-selected="tab.key === activeKey" :data-testid="`gate-tab-${tab.gateNo || tab.key}`" @click="activeKey = tab.key">{{ tab.gateNo ? `${tab.gateNo} 号` : tab.label }}</button>
        </div>
        <div class="rt-gate-body">
            <!-- 有坎高程/最大开高时画立面：坎线、当前开度高程、最大开度高程与闸叶位置。
                 缺几何字段时退回百分比标尺，不按经验补高程。 -->
            <svg v-if="hasGeometry" class="rt-gate-svg" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="diagramAria">
                <line :x1="DX1" :x2="DX2" :y1="y(sill)" :y2="y(sill)" stroke="#ffb454" stroke-opacity=".8" />
                <line :x1="DX1" :x2="DX2" :y1="y(sill + maxOpen)" :y2="y(sill + maxOpen)" stroke="currentColor" stroke-opacity=".45" stroke-dasharray="3 3" />
                <line :x1="DX1" :x2="DX2" :y1="y(sill + openHeight)" :y2="y(sill + openHeight)" stroke="#5fe3ff" stroke-opacity=".9" />
                <rect :x="DX1" :y="y(sill + openHeight)" :width="DX2 - DX1" :height="y(sill) - y(sill + openHeight)" fill="#5fe3ff" fill-opacity=".16" />
                <rect :x="DX1 + 4" :y="leafY" :width="DX2 - DX1 - 8" :height="leafHeight" fill="#8fb4bf" fill-opacity=".75" rx="1.5" />
                <text :x="DX2 + 4" :y="y(sill) + 3" class="rt-gate-tick" fill="#ffb454">坎 {{ formatM(sill) }}</text>
                <text :x="DX2 + 4" :y="y(sill + openHeight) + 3" class="rt-gate-tick" fill="#5fe3ff">开度 {{ formatM(sill + openHeight) }}</text>
                <text :x="DX2 + 4" :y="y(sill + maxOpen) + 3" class="rt-gate-tick">最大 {{ formatM(sill + maxOpen) }}</text>
            </svg>
            <svg v-else class="rt-gate-svg" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="diagramAria">
                <rect :x="DX1" :y="TOP" :width="DX2 - DX1" :height="BOTTOM - TOP" fill="rgba(95,227,255,.08)" stroke="currentColor" stroke-opacity="0.35" rx="3" />
                <rect :x="DX1" :y="BOTTOM - fillH" :width="DX2 - DX1" :height="fillH" fill="#5fe3ff" fill-opacity="0.55" rx="3" />
                <text :x="DX2 + 4" :y="TOP + 8" class="rt-gate-tick">最大 {{ rangeMax }}%</text>
                <text :x="DX2 + 4" :y="BOTTOM - 1" class="rt-gate-tick">0 点（全关）</text>
            </svg>
        </div>
        <dl v-if="hasGeometry" class="rt-gate-geom">
            <div><dt>坎高程</dt><dd>{{ formatM(sill) }}</dd></div>
            <div><dt>门高</dt><dd>{{ formatM(gateHeight) }}</dd></div>
            <div><dt>单孔净宽</dt><dd>{{ formatM(active.gateWidth) }}</dd></div>
            <div><dt>最大开高</dt><dd>{{ formatM(maxOpen) }}</dd></div>
            <div><dt>当前开高</dt><dd data-testid="gate-open-height">{{ formatM(openHeight) }}</dd></div>
            <div><dt>开度高程</dt><dd data-testid="gate-open-elevation">{{ formatM(sill + openHeight) }}</dd></div>
            <div><dt>最大开度高程</dt><dd>{{ formatM(sill + maxOpen) }}</dd></div>
            <div v-if="active.coefficient != null"><dt>流量系数</dt><dd>{{ Number(active.coefficient).toFixed(2) }}</dd></div>
            <div v-if="active.head_m != null"><dt>作用水头</dt><dd>{{ formatM(active.head_m) }}</dd></div>
        </dl>
        <ul class="rt-gate-rows" data-testid="gate-rows">
            <li v-for="row in payload.gates" :key="row.key" :data-tone="row.key === activeKey ? 'current' : null">
                <span>{{ row.gateNo ? `${row.gateNo} 号孔` : row.label }}</span>
                <b>{{ row.text }} {{ row.unit }}</b>
            </li>
            <li data-testid="gate-single-flow" :data-tone="active.flow_m3s != null ? null : 'missing'">
                <span>单孔流量{{ active.flowSource === 'allocate' ? '（按开度分摊）' : active.flowSource === 'orifice' ? '（孔口公式）' : '' }}</span>
                <b v-if="active.flow_m3s != null">{{ Number(active.flow_m3s).toFixed(3) }} m³/s</b>
                <b v-else class="is-muted">未配置孔口参数</b>
            </li>
            <li data-testid="gate-flow" :data-tone="payload.flow ? null : 'missing'">
                <span>出库流量（合计）</span>
                <b v-if="payload.flow">{{ payload.flow.text }} {{ payload.flow.unit }}</b>
                <b v-else class="is-muted">未接入</b>
            </li>
        </ul>
        <p class="rt-gate-foot">开度与开高按平台台账的坎高程、最大开高换算；单孔流量需要孔口参数，未配置时不拆分。</p>
    </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'

const props = defineProps({
    payload: { type: Object, default: null },
})

const W = 232
const H = 132
const TOP = 10
const BOTTOM = 104
const DX1 = 18
const DX2 = 104

const activeKey = ref('')
watch(() => props.payload?.current?.key, (key) => { if (key) activeKey.value = key }, { immediate: true })
watch(() => props.payload?.gates, (gates) => {
    if (!activeKey.value && gates?.length) activeKey.value = gates[0].key
}, { immediate: true })

const gateTabs = computed(() => Array.isArray(props.payload?.gates) ? props.payload.gates : [])
const active = computed(() => {
    const gates = gateTabs.value
    return gates.find((row) => row.key === activeKey.value) || props.payload?.current || { text: '—', unit: '%' }
})

const sill = computed(() => Number(active.value.sillElevation))
const maxOpen = computed(() => Number(active.value.openingMax))
const openHeight = computed(() => Number(active.value.openHeight))
const gateHeight = computed(() => Number(active.value.gateHeight))
const hasGeometry = computed(() => Number.isFinite(sill.value) && Number.isFinite(maxOpen.value) && maxOpen.value > 0)

function elevationSpan() {
    const top = sill.value + Math.max(maxOpen.value, Number.isFinite(gateHeight.value) ? gateHeight.value : 0)
    const lo = sill.value - 0.5
    const hi = Math.max(top, sill.value + maxOpen.value) + 0.5
    return { lo, hi: Math.max(hi, lo + 1) }
}
function y(elevation) {
    const { lo, hi } = elevationSpan()
    const value = Math.min(Math.max(Number(elevation), lo), hi)
    return BOTTOM - ((value - lo) / (hi - lo)) * (BOTTOM - TOP)
}
// 闸叶从当前开度高程往上画门高，超出图框时只画到顶框（视觉上“门还在孔口里”）。
const leafY = computed(() => {
    if (!hasGeometry.value || !Number.isFinite(openHeight.value)) return TOP
    return Math.max(TOP, y(sill.value + openHeight.value + (Number.isFinite(gateHeight.value) ? gateHeight.value : 0)))
})
const leafHeight = computed(() => {
    if (!hasGeometry.value) return 0
    return Math.max(1.5, y(sill.value + openHeight.value) - leafY.value)
})

const rangeMax = computed(() => {
    const value = Number(props.payload?.current?.rangeMax)
    return Number.isFinite(value) && value > 0 ? value : 100
})
const fillH = computed(() => {
    const value = Number(String(active.value.text).replace(/[^0-9.\-]/g, ''))
    const ratio = Number.isFinite(value) ? Math.min(Math.max(value / rangeMax.value, 0), 1) : 0
    return Math.max(2, ratio * (BOTTOM - TOP))
})

const diagramAria = computed(() => hasGeometry.value
    ? `闸门立面：坎高程 ${formatM(sill.value)}，当前开度 ${active.value.text}${active.value.unit}，开度高程 ${formatM(sill.value + openHeight.value)}，最大开度高程 ${formatM(sill.value + maxOpen.value)}`
    : `闸门开度 ${active.value.text}${active.value.unit}，0 到 ${rangeMax.value}%`)

function formatM(value) {
    const number = Number(value)
    return Number.isFinite(number) ? `${number.toFixed(2)} m` : '—'
}
</script>

<style scoped>
.rt-gate { margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(179, 206, 207, .14); color: #d7e6ea; font: 12px/1.45 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-gate *, .rt-gate *::before, .rt-gate *::after { box-sizing: border-box; }
.rt-gate-head { display: flex; align-items: baseline; gap: 8px; }
.rt-gate-head h3 { margin: 0; font-size: 11px; letter-spacing: .05em; color: #a3b6bb; font-weight: 600; }
.rt-gate-no { color: #7e9199; font-size: 10px; }
.rt-gate-value { margin-left: auto; font-size: 22px; font-weight: 500; line-height: 1; color: #d7f2ea; font-variant-numeric: tabular-nums; }
.rt-gate-value small { margin-left: 2px; font-size: 10px; color: #8fa5ad; font-weight: 400; }
.rt-gate-tabs { display: flex; gap: 4px; margin-top: 6px; }
.rt-gate-tab { flex: 1; min-width: 0; padding: 3px 4px; border: 1px solid rgba(179, 206, 207, .22); border-radius: 5px; background: transparent; color: #a3b6bb; font-size: 10px; cursor: pointer; }
.rt-gate-tab.is-active { border-color: #5fe3ff; color: #5fe3ff; background: rgba(95, 227, 255, .08); }
.rt-gate-body { margin-top: 4px; }
.rt-gate-svg { display: block; width: 100%; overflow: visible; }
.rt-gate-tick { font-size: 9.5px; fill: #8fa5ad; font-variant-numeric: tabular-nums; }
.rt-gate-geom { display: grid; gap: 3px; margin: 6px 0 0; padding: 6px 0 0; border-top: 1px dashed rgba(179, 206, 207, .12); }
.rt-gate-geom > div { display: flex; justify-content: space-between; gap: 8px; font-size: 10px; }
.rt-gate-geom dt { color: #7e9199; }
.rt-gate-geom dd { margin: 0; color: #d7f2ea; font-variant-numeric: tabular-nums; }
.rt-gate-rows { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.rt-gate-rows li { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 2px 7px; font-size: 11px; color: #a3b6bb; }
.rt-gate-rows li > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rt-gate-rows b { color: #d7f2ea; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rt-gate-rows li[data-tone='current'] b { color: #5fe3ff; }
.rt-gate-rows .is-muted { color: #7e9199; }
.rt-gate-foot { margin: 6px 0 0; color: #7e9199; font-size: 10px; }
</style>
