<template>
    <section class="rt-lref" data-testid="level-reference" aria-label="特征水位对比">
        <div class="rt-lref-head">
            <h3>特征水位对比</h3>
            <span class="rt-lref-note">{{ note }}</span>
        </div>
        <svg class="rt-lref-chart" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="chartAria">
            <!-- 纵轴起点不是 0：特征水位彼此只差几米，从 0 画柱差异看不见；
                 起点值写进底部说明行，不画在图内（实测会跟第一根柱的标签重叠）。 -->
            <line :x1="L" :x2="W - R" :y1="y0" :y2="y0" stroke="currentColor" stroke-opacity="0.35" />
            <g v-for="bar in bars" :key="bar.key">
                <rect :x="bar.x" :y="bar.y" :width="bar.w" :height="bar.h" :fill="bar.color" rx="2.5" :data-testid="`ref-bar-${bar.key}`" />
                <text :x="bar.x + bar.w / 2" :y="bar.y - 4" class="rt-lref-value" :fill="bar.color">{{ bar.levelText }}</text>
                <text :x="bar.x + bar.w / 2" :y="y0 + 11" class="rt-lref-label">{{ bar.label }}</text>
            </g>
        </svg>
        <ul class="rt-lref-rows">
            <li v-if="current" data-testid="ref-current">
                <span>当前水位</span>
                <b>{{ current.levelText }}</b>
                <small v-if="current.storageText">{{ current.storageText }}</small>
            </li>
            <li v-for="row in rows" :key="row.key" :data-testid="`ref-${row.key}`" :data-tone="row.tone">
                <span>{{ row.label }} {{ row.levelText }}</span>
                <b v-if="row.storageText">{{ row.storageText }}</b>
                <b v-else class="is-muted">库容{{ note }}</b>
                <small v-if="row.diffText">{{ row.diffText }}</small>
            </li>
            <li v-if="!rows.length" class="is-muted" data-testid="level-reference-empty">水库档案未登记特征水位</li>
        </ul>
        <p class="rt-lref-foot">柱高按水位绘制，纵轴自 {{ loLabel }} m 起（非从 0）。库容按库容曲线估算（内插/外推），非实测断面量算；不用于调度决策。</p>
    </section>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
    reference: { type: Object, default: null },
})

const W = 264
const H = 118
const L = 6
const R = 6
const TOP = 14
const AXIS = 86

const levels = computed(() => props.reference?.derived?.reference_levels || [])
const derived = computed(() => props.reference?.derived || null)
const note = computed(() => props.reference?.derived?.reference_levels_note || '')

const current = computed(() => {
    const value = derived.value?.level
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return null
    const storage = derived.value?.storage_wan_m3
    return {
        level: Number(value),
        levelText: `${Number(value).toFixed(2)} m`,
        storageText: storage === null || storage === undefined ? '' : `当前蓄量 ${formatWan(storage)}`,
    }
})

// 柱：当前水位 + 各特征水位，按水位升序；轴范围收窄到数据邻域，起点不是 0 已在图上注明。
const bars = computed(() => {
    const entries = [
        ...(current.value ? [{ key: 'current', label: '当前', level: current.value.level, color: '#5fe3ff' }] : []),
        ...levels.value.map((row) => ({
            key: row.key,
            label: shortLabel(row.label),
            level: Number(row.level),
            color: row.key === 'flood_limit_level' ? '#ffb454' : '#7aa6b8',
        })),
    ].filter((entry) => Number.isFinite(entry.level))
    if (!entries.length) return []
    const values = entries.map((entry) => entry.level)
    let lo = Math.min(...values)
    let hi = Math.max(...values)
    const span = Math.max(1.5, hi - lo)
    lo -= span * 0.18
    hi += span * 0.12
    const plotH = AXIS - TOP
    const slot = (W - L - R) / entries.length
    const barW = Math.min(30, slot * 0.56)
    return entries.map((entry, index) => {
        const h = Math.max(3, ((entry.level - lo) / (hi - lo)) * plotH)
        return {
            ...entry,
            levelText: entry.level.toFixed(2),
            x: L + index * slot + (slot - barW) / 2,
            y: TOP + plotH - h,
            w: barW,
            h,
        }
    })
})

const y0 = AXIS
const loLabel = computed(() => {
    if (!bars.value.length) return ''
    const lo = Math.min(...bars.value.map((bar) => bar.level))
    return `${Math.floor(lo)} m`
})
const chartAria = computed(() => {
    const parts = bars.value.map((bar) => `${bar.label} ${bar.levelText}`)
    return `特征水位柱状图：${parts.join('、')}${current.value ? `，当前蓄量 ${current.value.storageText || '未配置库容曲线'}` : ''}`
})

const rows = computed(() => levels.value.map((row) => {
    const currentStorage = derived.value?.storage_wan_m3
    const diff = row.storage_diff_wan_m3
    let tone = null
    let diffText = ''
    if (diff !== null && diff !== undefined && Number.isFinite(Number(diff))) {
        const value = Number(diff)
        if (row.key === 'flood_limit_level') tone = value >= 0 ? 'danger' : 'normal'
        tone = tone || (value >= 0 ? 'above' : 'below')
        diffText = value >= 0 ? `当前库容已超该水位 ${formatWan(value)}` : `距该水位还差 ${formatWan(Math.abs(value))}`
    }
    void currentStorage
    return {
        key: row.key,
        label: row.label,
        levelText: `${Number(row.level).toFixed(2)} m`,
        storageText: row.storage_wan_m3 === null || row.storage_wan_m3 === undefined ? '' : `库容 ${formatWan(row.storage_wan_m3)}`,
        diffText,
        tone,
    }
}))

function shortLabel(label) {
    // 柱下标签空间有限：正常蓄水位→正常，校核洪水位→校核
    return label.replace('水位', '').replace('蓄', '').replace('洪水', '').slice(0, 3)
}
function formatWan(value) {
    return `${Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万 m³`
}
</script>

<style scoped>
.rt-lref { margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(179, 206, 207, .14); color: #d7e6ea; font: 12px/1.45 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-lref *, .rt-lref *::before, .rt-lref *::after { box-sizing: border-box; }
.rt-lref-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.rt-lref-head h3 { margin: 0; font-size: 11px; letter-spacing: .05em; color: #a3b6bb; font-weight: 600; }
.rt-lref-note { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #7e9199; font-size: 10px; }
.rt-lref-chart { display: block; width: 100%; margin-top: 2px; color: #6f838a; overflow: visible; }
.rt-lref-axis, .rt-lref-label { font-size: 10px; fill: #8fa5ad; text-anchor: middle; }
.rt-lref-axis { text-anchor: start; }
.rt-lref-value { font-size: 10px; text-anchor: middle; font-variant-numeric: tabular-nums; }
.rt-lref-rows { margin: 4px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
/* 行内允许收缩换行：nowrap 长行会把 grid 列（.rt-right-panels）按 max-content 撑破容器。 */
.rt-lref-rows li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 7px; font-size: 11px; color: #a3b6bb; }
.rt-lref-rows li > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rt-lref-rows b { color: #d7f2ea; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rt-lref-rows small { flex-basis: 100%; color: #7e9199; font-size: 10px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rt-lref-rows li[data-tone='danger'] b { color: #ff8787; }
.rt-lref-rows li[data-tone='above'] small { color: #ffb454; }
.rt-lref-rows .is-muted { color: #7e9199; }
.rt-lref-foot { margin: 6px 0 0; color: #7e9199; font-size: 10px; }
</style>
