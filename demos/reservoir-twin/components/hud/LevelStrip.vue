<template>
    <aside class="rt-levelstrip" :class="{ 'is-compact': compact }" data-testid="level-strip" aria-label="水位分带与派生量">
        <div class="rt-levelstrip-head">
            <h2>水位分带</h2>
            <strong>{{ levelText }}</strong>
            <span v-if="margin !== null" :data-tone="marginTone">
                {{ margin >= 0 ? `超汛限 ${margin.toFixed(2)} m` : `距汛限 ${Math.abs(margin).toFixed(2)} m` }}
            </span>
            <span v-else class="is-muted">汛限未登记</span>
            <em v-if="!compact" class="rt-levelstrip-legend">3D 面 = 汛限/坝顶</em>
        </div>
        <div v-if="!compact" class="rt-levelstrip-track" :style="{ background: gradient }" role="img" :aria-label="ariaLabel">
            <span v-if="levelPct !== null" class="rt-levelstrip-fill" :data-tone="marginTone" :style="{ width: `${levelPct}%` }" />
            <span v-for="mark in marks" :key="mark.key" class="rt-levelstrip-mark" :style="{ left: `${mark.pct}%` }" :data-tone="mark.tone" :title="`${mark.label} ${mark.value.toFixed(2)} m`">
                <i />
                <em>{{ mark.label }}</em>
                <b>{{ mark.value.toFixed(2) }}</b>
            </span>
        </div>
        <ul class="rt-levelstrip-stats">
            <li v-if="derived?.storage_wan_m3 != null"><span>蓄水量</span><b>{{ formatNumber(derived.storage_wan_m3, 0) }} 万 m³</b></li>
            <li v-if="derived?.storage_ratio != null"><span>库容占比</span><b>{{ derived.storage_ratio }}%</b></li>
            <li v-if="derived?.rain_capacity_mm != null"><span>可纳雨</span><b>{{ derived.rain_capacity_mm }} mm</b></li>
            <li v-if="!compact && derived?.remaining_storage_wan_m3 != null"><span>剩余调蓄</span><b>{{ formatNumber(derived.remaining_storage_wan_m3, 0) }} 万 m³</b></li>
            <li v-if="derived && derived.rain_capacity_mm == null" class="is-muted"><span>纳雨能力</span><b>未配置库容曲线</b></li>
            <li v-if="compact" class="is-muted"><span>概化估算</span></li>
        </ul>
        <p v-if="!compact" class="rt-levelstrip-note">蓄水量与纳雨能力为概化估算，非专业洪水预报，不得作为调度依据。</p>
    </aside>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
    levels: { type: Object, default: null },
    level: { type: Number, default: null },
    derived: { type: Object, default: null },
    compact: { type: Boolean, default: false },
})

const character = computed(() => {
    const source = props.levels || {}
    const items = [
        { key: 'dead', label: '死水位', value: numberOrNull(source.dead_level), tone: 'muted' },
        { key: 'normal', label: '正常蓄水位', value: numberOrNull(source.normal_level), tone: 'normal' },
        { key: 'flood', label: '汛限', value: numberOrNull(source.flood_limit_level), tone: 'warn' },
        { key: 'crest', label: '坝顶', value: numberOrNull(source.crest_elevation), tone: 'danger' },
    ]
    return items.filter((item) => item.value !== null)
})

const domain = computed(() => {
    const values = character.value.map((item) => item.value)
    if (Number.isFinite(props.level)) values.push(props.level)
    if (!values.length) return null
    const min = Math.min(...values)
    const max = Math.max(...values)
    const pad = Math.max(0.2, (max - min) * 0.08)
    return { min: min - pad, max: max + pad }
})

function pct(value) {
    const box = domain.value
    if (!box || !Number.isFinite(value) || box.max <= box.min) return null
    return Math.max(0, Math.min(100, ((value - box.min) / (box.max - box.min)) * 100))
}

const marks = computed(() => character.value
    .map((item) => ({ ...item, pct: pct(item.value) }))
    .filter((item) => item.pct !== null))

const levelPct = computed(() => pct(props.level))
const levelText = computed(() => (Number.isFinite(props.level) ? `${props.level.toFixed(2)} m` : '暂无水位'))
const margin = computed(() => {
    const flood = numberOrNull(props.levels?.flood_limit_level)
    if (flood === null || !Number.isFinite(props.level)) return null
    return props.level - flood
})
const marginTone = computed(() => {
    if (margin.value === null) return 'normal'
    if (margin.value >= 0) return 'danger'
    if (margin.value >= -0.5) return 'warn'
    return 'normal'
})
const gradient = computed(() => {
    const flood = pct(numberOrNull(props.levels?.flood_limit_level))
    const crest = pct(numberOrNull(props.levels?.crest_elevation))
    if (flood === null && crest === null) return 'rgba(179, 206, 207, .2)'
    const f = flood ?? 70
    const c = crest ?? 92
    return `linear-gradient(90deg, rgba(131,191,174,.42) 0%, rgba(131,191,174,.42) ${f}%, rgba(255,180,84,.5) ${f}%, rgba(255,180,84,.5) ${c}%, rgba(255,107,107,.55) ${c}%, rgba(255,107,107,.55) 100%)`
})
const ariaLabel = computed(() => {
    const parts = character.value.map((item) => `${item.label} ${item.value.toFixed(2)} 米`)
    return `水位分带：${parts.join('，')}；当前 ${levelText.value}`
})

function numberOrNull(value) {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
}

function formatNumber(value, digits) {
    return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: 0 })
}
</script>

<style scoped>
.rt-levelstrip { position: relative; width: 100%; padding: 9px 13px 8px; color: #e5eeed; border: 1px solid rgba(179, 206, 207, .22); border-radius: 12px; background: rgba(11, 24, 34, .97); box-shadow: 0 8px 24px rgba(5, 15, 23, .24); font: 12px/1.45 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-levelstrip *, .rt-levelstrip *::before, .rt-levelstrip *::after { box-sizing: border-box; }
.rt-levelstrip-head { display: flex; align-items: baseline; gap: 10px; }
.rt-levelstrip-head h2 { margin: 0; font-size: 11px; letter-spacing: .06em; color: #a3b6bb; font-weight: 600; }
.rt-levelstrip-head strong { color: #e8f8ff; font-size: 19px; font-variant-numeric: tabular-nums; }
.rt-levelstrip-head span { font-size: 11px; color: #b5ddcf; }
.rt-levelstrip-head span[data-tone='warn'] { color: #ffb454; }
.rt-levelstrip-head span[data-tone='danger'] { color: #ff8787; }
.rt-levelstrip-head .is-muted { color: #7e9199; }
.rt-levelstrip-legend { margin-left: auto; font-style: normal; font-size: 9px; color: #6f838a; }
/* 刻度标签绝对定位在轨道下方，留出的下边距必须容下标签两行，否则会压住派生量。 */
.rt-levelstrip-track { position: relative; height: 12px; margin: 16px 0 34px; border-radius: 6px; overflow: visible; }
.rt-levelstrip-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 6px; background: linear-gradient(90deg, rgba(131, 191, 174, .15), rgba(131, 191, 174, .85)); }
.rt-levelstrip-fill[data-tone='warn'] { background: linear-gradient(90deg, rgba(255, 180, 84, .2), rgba(255, 180, 84, .9)); }
.rt-levelstrip-fill[data-tone='danger'] { background: linear-gradient(90deg, rgba(255, 107, 107, .25), rgba(255, 107, 107, .95)); }
.rt-levelstrip-mark { position: absolute; top: -6px; transform: translateX(-50%); display: flex; flex-direction: column; align-items: center; gap: 1px; pointer-events: none; }
.rt-levelstrip-mark i { width: 2px; height: 24px; background: rgba(232, 248, 255, .55); }
.rt-levelstrip-mark em { font-style: normal; font-size: 9px; color: #a3b6bb; white-space: nowrap; }
.rt-levelstrip-mark b { font-size: 9px; color: #cfe3ea; font-variant-numeric: tabular-nums; white-space: nowrap; font-weight: 500; }
.rt-levelstrip-mark[data-tone='warn'] i { background: #ffb454; }
.rt-levelstrip-mark[data-tone='danger'] i { background: #ff6b6b; }
.rt-levelstrip-stats { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0; padding: 0; list-style: none; }
.rt-levelstrip-stats li { display: flex; align-items: baseline; gap: 5px; font-size: 10px; color: #7e9199; white-space: nowrap; }
.rt-levelstrip-stats b { color: #d7f2ea; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rt-levelstrip-stats .is-muted b { color: #7e9199; }
.rt-levelstrip-note { margin: 5px 0 0; font-size: 9px; color: #6f838a; line-height: 1.4; }
.rt-levelstrip.is-compact { display: block; padding: 6px 12px; }
.rt-levelstrip.is-compact .rt-levelstrip-head { gap: 8px; flex: none; }
.rt-levelstrip.is-compact .rt-levelstrip-head h2 { font-size: 10px; }
.rt-levelstrip.is-compact .rt-levelstrip-head strong { font-size: 16px; }
.rt-levelstrip.is-compact .rt-levelstrip-stats { margin-top: 3px; flex-wrap: nowrap; gap: 4px 14px; overflow: hidden; }
.rt-levelstrip.is-compact .rt-levelstrip-stats li { overflow: hidden; text-overflow: ellipsis; }
.rt-levelstrip.is-compact .rt-levelstrip-stats b { font-size: 11px; }
</style>
