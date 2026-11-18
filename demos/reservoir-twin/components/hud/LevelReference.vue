<template>
    <section class="rt-lref" data-testid="level-reference" aria-label="特征水位与库容">
        <div class="rt-lref-head">
            <h3>特征水位与库容</h3>
            <span class="rt-lref-note">{{ note }}</span>
        </div>
        <!-- 梯图：左侧是水位名称与高程线，右侧色带是该两段水位之间的区间库容。
             纵轴按数据邻域裁剪，不画 0 基线，避免几米的高差被压平。 -->
        <svg class="rt-lref-chart" :viewBox="`0 0 ${W} ${H}`" role="img" :aria-label="chartAria">
            <g v-for="row in lineRows" :key="row.key">
                <text :x="NAME_X" :y="row.y - 3" class="rt-lref-name" :data-tone="row.tone">{{ row.short }}</text>
                <line :x1="LINE_X1" :x2="BAND_X" :y1="row.y" :y2="row.y" :stroke="row.color" :stroke-opacity="row.key === 'flood_limit_level' ? .65 : .28" :stroke-dasharray="row.tone === 'danger' ? '3 3' : null" />
                <text :x="ELEV_X" :y="row.y + 3" class="rt-lref-elev">{{ row.levelText }}</text>
            </g>
            <g v-for="band in bands" :key="band.key">
                <rect :x="BAND_X" :y="band.y" :width="BAND_W" :height="band.h" :fill="band.color" fill-opacity=".7" rx="2" :data-testid="`ref-layer-${band.key}`" />
            </g>
            <g v-if="currentDot">
                <line :x1="LINE_X1" :x2="BAND_X + BAND_W" :y1="currentDot.y" :y2="currentDot.y" stroke="#5fe3ff" stroke-width="1.2" />
                <circle :cx="LINE_X1" :cy="currentDot.y" r="2.6" fill="#5fe3ff" />
                <text :x="LINE_X1 + 4" :y="currentDot.y - 4" class="rt-lref-current">{{ currentDot.label }}</text>
            </g>
        </svg>
        <ul class="rt-lref-rows">
            <li v-if="current" data-testid="ref-current">
                <span>当前水位</span>
                <b>{{ current.levelText }}</b>
                <small v-if="current.storageText">{{ current.storageText }}</small>
                <small v-if="normalDiffText" data-testid="ref-current-normal-diff">{{ normalDiffText }}</small>
            </li>
            <li v-for="row in layerRows" :key="row.key" :data-testid="`ref-layer-row-${row.key}`" class="rt-lref-layer">
                <span><i class="rt-lref-dot" :style="{ background: row.color }" />{{ row.label }}</span>
                <b v-if="row.volumeText">{{ row.volumeText }}</b>
                <b v-else class="is-muted">未配置</b>
                <small v-if="row.rangeText">{{ row.rangeText }}</small>
            </li>
            <li v-for="row in rows" :key="row.key" :data-testid="`ref-${row.key}`" :data-tone="row.tone">
                <span>{{ row.label }} {{ row.levelText }}</span>
                <b v-if="row.storageText">{{ row.storageText }}</b>
                <b v-else class="is-muted">库容未配置</b>
                <small v-if="row.diffText">{{ row.diffText }}</small>
            </li>
            <li v-if="!rows.length" class="is-muted" data-testid="level-reference-empty">水库档案未登记特征水位</li>
        </ul>
        <p class="rt-lref-foot">纵轴自 {{ loLabel }} m 起（非从 0）；色带为相邻特征水位之间的区间库容。</p>
    </section>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
    reference: { type: Object, default: null },
})

const W = 264
const H = 196
const TOP = 10
const BOTTOM = 186
const NAME_X = 0
const LINE_X1 = 66
const BAND_X = 184
const BAND_W = 22
const ELEV_X = 210

const LAYER_COLORS = { dead: '#4b6f7a', utilization: '#2f8f9d', flood: '#c98a3f', regulation: '#a05a5a' }

const levels = computed(() => props.reference?.derived?.reference_levels || [])
const derived = computed(() => props.reference?.derived || null)
const note = computed(() => props.reference?.derived?.reference_levels_note || '')
const layers = computed(() => derived.value?.capacity_layers || [])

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

// 同一高程的相邻特征水位（演示库汛限=正常）合并成一行，避免两条线叠在一起。
const uniqueLevels = computed(() => {
    const groups = new Map()
    for (const row of levels.value) {
        const value = Number(row.level)
        if (!Number.isFinite(value)) continue
        const key = value.toFixed(3)
        const group = groups.get(key)
        if (group) {
            group.labels.push(row)
        } else {
            groups.set(key, { key, level: value, labels: [row] })
        }
    }
    return [...groups.values()].sort((a, b) => a.level - b.level)
})

const scale = computed(() => {
    const values = uniqueLevels.value.map((row) => row.level)
    if (current.value) values.push(current.value.level)
    const layerValues = layers.value.flatMap((row) => [row.from_level, row.to_level]).filter((v) => v !== null && v !== undefined).map(Number)
    values.push(...layerValues)
    if (!values.length) return null
    let lo = Math.min(...values)
    let hi = Math.max(...values)
    const span = Math.max(1.5, hi - lo)
    lo -= span * 0.12
    hi += span * 0.12
    return { lo, hi }
})

const yOf = (level) => {
    if (!scale.value) return TOP
    const { lo, hi } = scale.value
    return BOTTOM - ((Number(level) - lo) / (hi - lo)) * (BOTTOM - TOP)
}

const lineRows = computed(() => uniqueLevels.value.map((row) => {
    const primary = row.labels.find((item) => item.key === 'flood_limit_level') || row.labels[0]
    const labels = row.labels.map((item) => item.label)
    const short = labels.map(shortLabel).filter((item, index, all) => all.indexOf(item) === index).join('/')
    return {
        key: row.key,
        short,
        levelText: `${row.level.toFixed(2)}`,
        y: yOf(row.level),
        color: primary.key === 'flood_limit_level' ? '#ffb454' : '#7aa6b8',
        tone: primary.key === 'flood_limit_level' ? 'danger' : null,
    }
}))

const bands = computed(() => {
    if (!scale.value) return []
    return layers.value
        .filter((row) => row.configured && row.from_level !== null && row.to_level !== null)
        .map((row) => {
            const yTop = yOf(row.to_level)
            const yBottom = yOf(row.from_level)
            return {
                key: row.key,
                y: yTop,
                h: Math.max(2, yBottom - yTop),
                color: LAYER_COLORS[row.key] || '#7aa6b8',
                short: row.label.replace('库容', '').slice(0, 2),
            }
        })
})

const currentDot = computed(() => {
    if (!current.value || !scale.value) return null
    return { y: yOf(current.value.level), label: `当前 ${current.value.levelText}` }
})

const loLabel = computed(() => (scale.value ? `${scale.value.lo.toFixed(0)} m` : '—'))

const chartAria = computed(() => {
    const lines = lineRows.value.map((row) => `${row.short} ${row.levelText} m`).join('、')
    const volume = layerRows.value
        .map((row) => `${row.label}${row.volumeText || '未配置'}`)
        .join('、')
    return `特征水位与库容梯图：${lines}${current.value ? `；当前 ${current.value.levelText}` : ''}；${volume}`
})

const layerRows = computed(() => layers.value.map((row) => ({
    key: row.key,
    label: row.label,
    color: LAYER_COLORS[row.key] || '#7aa6b8',
    volumeText: row.volume_wan_m3 === null || row.volume_wan_m3 === undefined ? '' : formatWan(row.volume_wan_m3),
    rangeText: row.from_level === null || row.from_level === undefined
        ? (row.to_level === null ? '' : `至 ${Number(row.to_level).toFixed(2)} m`)
        : `${Number(row.from_level).toFixed(2)} → ${Number(row.to_level).toFixed(2)} m`,
})))

const rows = computed(() => levels.value.map((row) => {
    const diff = row.storage_diff_wan_m3
    let tone = null
    let diffText = ''
    if (diff !== null && diff !== undefined && Number.isFinite(Number(diff))) {
        const value = Number(diff)
        if (row.key === 'flood_limit_level') tone = value >= 0 ? 'danger' : 'normal'
        tone = tone || (value >= 0 ? 'above' : 'below')
        diffText = value >= 0 ? `当前库容已超该水位 ${formatWan(value)}` : `距该水位还差 ${formatWan(Math.abs(value))}`
    }
    return {
        key: row.key,
        label: row.label,
        levelText: `${Number(row.level).toFixed(2)} m`,
        storageText: row.storage_wan_m3 === null || row.storage_wan_m3 === undefined ? '' : `库容 ${formatWan(row.storage_wan_m3)}`,
        diffText,
        tone,
    }
}))

const normalDiffText = computed(() => {
    const value = derived.value?.current_vs_normal_storage_wan_m3
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return ''
    const amount = formatWan(Math.abs(Number(value)))
    return Number(value) >= 0 ? `较正常蓄水位库容多 ${amount}` : `较正常蓄水位库容少 ${amount}`
})

function shortLabel(label) {
    return label.replace('水位', '').replace('蓄', '').replace('洪水', '').slice(0, 4)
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
.rt-lref-name { font-size: 9.5px; fill: #a3b6bb; }
.rt-lref-name[data-tone='danger'] { fill: #ffb454; }
.rt-lref-elev { font-size: 9.5px; fill: #d7f2ea; font-variant-numeric: tabular-nums; }
.rt-lref-current { font-size: 9.5px; fill: #5fe3ff; font-variant-numeric: tabular-nums; }
.rt-lref-rows { margin: 4px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
/* 行内允许收缩换行：nowrap 长行会把 grid 列（.rt-right-panels）按 max-content 撑破容器。 */
.rt-lref-rows li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 7px; font-size: 11px; color: #a3b6bb; }
.rt-lref-rows li > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rt-lref-rows b { color: #d7f2ea; font-weight: 400; font-variant-numeric: tabular-nums; white-space: nowrap; }
.rt-lref-rows small { flex-basis: 100%; color: #7e9199; font-size: 10px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rt-lref-rows li[data-tone='danger'] b { color: #ff8787; }
.rt-lref-rows li[data-tone='above'] small { color: #ffb454; }
.rt-lref-rows .is-muted { color: #7e9199; }
.rt-lref-layer { border-top: 1px dashed rgba(179, 206, 207, .12); padding-top: 3px; }
.rt-lref-dot { display: inline-block; width: 7px; height: 7px; margin-right: 5px; border-radius: 2px; vertical-align: baseline; }
.rt-lref-foot { margin: 6px 0 0; color: #7e9199; font-size: 10px; }
</style>
