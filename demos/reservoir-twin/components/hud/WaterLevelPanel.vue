<template>
    <aside class="rt-wl" :class="{ 'is-compact': compact, 'is-collapsed': collapsed }" data-testid="water-level-panel" :data-collapsed="collapsed">
        <div v-if="collapsed" class="rt-wl-strip">
            <h2>水位</h2>
            <strong>{{ levelText }}</strong>
            <span v-if="margin !== null" :data-tone="marginTone">{{ marginText }}</span>
            <svg class="rt-wl-spark" width="120" height="22" viewBox="0 0 120 22" aria-hidden="true">
                <polyline v-for="(run, i) in sparkPaths" :key="i" :points="run" fill="none" stroke="#6fd3c0" stroke-width="1.6" stroke-linejoin="round" />
            </svg>
            <span class="rt-wl-time">{{ stripTime }}</span>
            <span v-if="hasForecast" class="rt-wl-foot">含预报 · 非专业洪水预报，不得作为调度依据</span>
            <button type="button" class="rt-wl-btn rt-wl-toggle" data-testid="level-expand" @click="toggleCollapsed">展开</button>
        </div>
        <template v-else>
            <div class="rt-wl-head">
                <h2>水位过程</h2>
                <strong>{{ levelText }}</strong>
                <span v-if="margin !== null" :data-tone="marginTone">{{ marginText }}</span>
                <span v-else class="is-muted">汛限未登记</span>
                <span v-if="crestGap !== null && !compact" :data-tone="crestGap < 0 ? 'danger' : null" :class="{ 'is-muted': crestGap >= 0 }">
                    {{ crestGap >= 0 ? `距坝顶 ${crestGap.toFixed(2)} m` : `超坝顶 ${Math.abs(crestGap).toFixed(2)} m` }}
                </span>
                <span class="rt-wl-badge" :data-segment="segment" :data-active="active" :title="panelNote">{{ segmentLabel }}</span>
                <button type="button" class="rt-wl-btn rt-wl-toggle" data-testid="level-collapse" aria-label="收起水位面板，露出坝体" @click="toggleCollapsed">收起</button>
            </div>
            <div
                ref="chartEl"
                class="rt-wl-chart"
                data-testid="level-chart"
                role="slider"
                tabindex="0"
                aria-label="水位过程与时间轴，左右方向键逐帧定位"
                :aria-valuemin="0"
                :aria-valuemax="Math.max(0, frames.length - 1)"
                :aria-valuenow="index"
                :aria-valuetext="`${displayTime} ${levelText} ${segmentLabel}`"
                @pointerdown="onPointerDown"
                @pointermove="onPointerMove"
                @pointerup="onPointerUp"
                @pointercancel="onPointerUp"
                @keydown="onKeydown"
            >
                <svg v-if="!chart.empty" class="rt-wl-svg" :width="chart.w" :height="chart.h" :viewBox="`0 0 ${chart.w} ${chart.h}`" aria-hidden="true">
                    <defs>
                        <linearGradient id="rt-wl-fill" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="0" stop-color="rgba(111,211,192,.26)" />
                            <stop offset="1" stop-color="rgba(111,211,192,0)" />
                        </linearGradient>
                    </defs>
                    <rect v-if="chart.forecastFrom !== null" :x="chart.forecastFrom" :y="chart.t" :width="Math.max(0, chart.w - chart.r - chart.forecastFrom)" :height="chart.plotH" fill="rgba(255,180,84,.07)" />
                    <line v-if="chart.floodY !== null" :x1="chart.l" :x2="chart.w - chart.r" :y1="chart.floodY" :y2="chart.floodY" stroke="rgba(255,180,84,.7)" stroke-width="1" stroke-dasharray="4 3" />
                    <text v-if="chart.floodY !== null" :x="chart.w - chart.r + 6" :y="chart.floodY + 3.5" class="rt-wl-tick" fill="#c9a06a">汛限 {{ floodText }}</text>
                    <path v-if="chart.band" :d="chart.band" fill="rgba(255,180,84,.13)" data-testid="forecast-band" />
                    <path v-for="(d, i) in chart.areas" :key="`a${i}`" :d="d" fill="url(#rt-wl-fill)" />
                    <polyline v-for="(p, i) in chart.history" :key="`h${i}`" :points="p" fill="none" stroke="#6fd3c0" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
                    <polyline v-for="(p, i) in chart.forecast" :key="`f${i}`" :points="p" fill="none" stroke="#ffb454" stroke-width="2" stroke-dasharray="5 4" stroke-linejoin="round" stroke-linecap="round" />
                    <line v-if="chart.nowX !== null" :x1="chart.nowX" :x2="chart.nowX" :y1="chart.t" :y2="chart.t + chart.plotH" stroke="rgba(232,248,255,.3)" stroke-width="1" />
                    <line v-if="chart.playX !== null" :x1="chart.playX" :x2="chart.playX" :y1="chart.t" :y2="chart.t + chart.plotH" stroke="#e8f8ff" stroke-width="1.4" />
                    <circle v-if="chart.playDot" :cx="chart.playDot[0]" :cy="chart.playDot[1]" r="3.4" fill="#e8f8ff" stroke="#6fd3c0" stroke-width="2" />
                    <text :x="chart.l" :y="chart.h - 4" class="rt-wl-tick">{{ startLabel }}</text>
                    <text v-if="chart.nowX !== null && !compact" :x="chart.nowX" :y="chart.h - 4" class="rt-wl-tick rt-wl-tick-now" text-anchor="middle">现在</text>
                    <text :x="chart.w - chart.r" :y="chart.h - 4" class="rt-wl-tick" text-anchor="end">{{ endLabel }}</text>
                </svg>
                <p v-else class="rt-wl-empty">暂无实测过程线</p>
            </div>
            <ul class="rt-wl-stats">
                <li v-if="derived?.storage_wan_m3 != null"><span>蓄水量</span><b>{{ formatNumber(derived.storage_wan_m3, 0) }} 万 m³</b></li>
                <li v-if="derived?.storage_ratio != null"><span>库容占比</span><b>{{ derived.storage_ratio }}%</b></li>
                <li v-if="derived?.rain_capacity_mm != null"><span>可纳雨</span><b>{{ derived.rain_capacity_mm }} mm</b></li>
                <li v-if="!compact && derived?.remaining_storage_wan_m3 != null"><span>剩余调蓄</span><b>{{ formatNumber(derived.remaining_storage_wan_m3, 0) }} 万 m³</b></li>
                <li v-if="arrival" data-testid="forecast-arrival"><span>预报峰值</span><b>{{ arrival.peakText }}</b></li>
                <li v-if="arrival?.flood" data-testid="forecast-flood-arrival" :data-tone="arrival.flood.stale ? 'stale' : (arrival.flood.over ? 'danger' : null)">
                    <span>{{ arrival.flood.over ? '预报超汛限' : '预报到汛限' }}</span><b>{{ arrival.flood.text }}</b>
                </li>
                <li v-if="arrival?.crest" data-testid="forecast-crest-arrival" :data-tone="arrival.crest.stale ? 'stale' : 'danger'"><span>预报到坝顶</span><b>{{ arrival.crest.text }}</b></li>
                <li v-if="derived && derived.rain_capacity_mm == null" class="is-muted"><span>纳雨能力</span><b>未配置库容曲线</b></li>
                <li v-if="!derived" class="is-muted"><span>派生量</span><b>平台未返回</b></li>
            </ul>
            <div class="rt-wl-actions">
                <button type="button" data-testid="timeline-toggle" :disabled="frames.length < 2" :aria-pressed="playing" @click="$emit('toggle')">{{ playing ? '暂停' : '播放' }}</button>
                <label>速度
                    <select data-testid="timeline-speed" :value="speed" @change="updateSpeed">
                        <option :value="1">1×</option>
                        <option :value="2">2×</option>
                        <option :value="4">4×</option>
                        <option :value="8">8×</option>
                    </select>
                </label>
                <label>范围
                    <select data-testid="history-range" :value="hours" @change="$emit('range', Number($event.target.value))">
                        <option :value="24">24 小时</option>
                        <option :value="72">3 天</option>
                        <option :value="168">7 天</option>
                        <option :value="720">30 天</option>
                    </select>
                </label>
                <button type="button" data-testid="timeline-live" :disabled="!active" @click="$emit('live')">回到实时</button>
                <span v-if="peakInfo" class="rt-wl-stat" data-testid="history-stats">
                    峰值 {{ peakInfo.peak.toFixed(2) }} m
                    <template v-if="peakInfo.over"> · 超汛限 {{ peakInfo.overHours.toFixed(1) }} h</template>
                </span>
                <span class="rt-wl-foot" :title="panelNote">{{ footNote }}</span>
            </div>
            <div class="rt-wl-scenarios" data-testid="scenario-compare">
                <button type="button" data-testid="scenario-load" :disabled="scenariosLoading" @click="$emit('load-scenarios')">
                    {{ scenariosLoading ? '计算中…' : scenarios ? '刷新情景' : '情景对比' }}
                </button>
                <template v-if="scenarios">
                    <p v-if="!scenarios.available" class="rt-wl-scenario-note">{{ scenarios.reason || '暂无可比情景' }}</p>
                    <template v-else>
                        <p class="rt-wl-scenario-meta" data-testid="scenario-meta">
                            基准雨量 {{ baseRainText }} · {{ scenarios.rain_source || '雨量来源未记录' }}{{ scenarios.rain_is_demo ? '（示意）' : '' }}
                        </p>
                        <ul class="rt-wl-scenario-list">
                            <li v-for="row in scenarios.scenarios" :key="row.key" :data-testid="`scenario-${row.key}`">
                                <span>{{ row.label }}</span>
                                <b v-if="row.available">{{ Number(row.peak_level).toFixed(2) }} m · {{ row.time_to_flood_limit_h == null ? '不达汛限' : `${row.time_to_flood_limit_h} h 到汛限` }}</b>
                                <b v-else class="is-muted">不可用</b>
                            </li>
                        </ul>
                    </template>
                    <p class="rt-wl-scenario-note">{{ scenarios.note }}</p>
                </template>
            </div>
        </template>
    </aside>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { formatFrameTime, nearestFrameIndex, parseTs, toneForLevel } from '../../common/timeline.js'

const props = defineProps({
    frames: { type: Array, default: () => [] },
    index: { type: Number, default: 0 },
    nowIndex: { type: Number, default: 0 },
    playing: { type: Boolean, default: false },
    speed: { type: Number, default: 2 },
    level: { type: Number, default: null },
    levels: { type: Object, default: null },
    derived: { type: Object, default: null },
    spanLabel: { type: String, default: '' },
    active: { type: Boolean, default: false },
    hasForecast: { type: Boolean, default: false },
    forecast: { type: Object, default: null },
    compact: { type: Boolean, default: false },
    hours: { type: Number, default: 48 },
    scenarios: { type: Object, default: null },
    scenariosLoading: { type: Boolean, default: false },
})
const emit = defineEmits(['seek', 'toggle', 'live', 'update:speed', 'range', 'load-scenarios'])

// 预报到达时刻直接取后端逐点判定结果，不在前端插值。
const arrival = computed(() => {
    const summary = props.forecast?.summary
    if (!summary) return null
    const peak = numberOrNull(summary.peak_level)
    const floodHours = numberOrNull(summary.time_to_flood_limit_h)
    const crestHours = numberOrNull(summary.time_to_crest_h)
    const describe = (hours, at) => {
        if (hours === null) return null
        const over = Number.isFinite(props.level) && floodLimit.value !== null && props.level > floodLimit.value
        // 预报基准时刻可能早于当前时间，不能把已过去的预报时刻说成"N 小时后"。
        const atMs = parseTs(at?.ts)
        if (Number.isFinite(atMs)) {
            const remaining = (atMs - Date.now()) / 3_600_000
            if (remaining <= 0) {
                return {
                    over: Boolean(over),
                    stale: true,
                    text: `预报时刻已过（${formatFrameTime(at.ts)}）`,
                }
            }
            return { over: false, stale: false, text: `${remaining < 1 ? '不足 1' : Math.ceil(remaining)} h 后（${formatFrameTime(at.ts)}）` }
        }
        if (hours <= 0) return { over: Boolean(over), stale: false, text: '当前已到' }
        return { over: false, stale: false, text: `${hours} h 后` }
    }
    return {
        peakText: peak === null ? '未提供' : `${peak.toFixed(2)} m`,
        flood: describe(floodHours, summary.flood_limit_at),
        crest: describe(crestHours, summary.crest_at),
    }
})

// 情景对比与水位面板的预报留痕来自不同雨量源，基准雨量必须一起显示。
const baseRainText = computed(() => {
    const value = numberOrNull(props.scenarios?.base_rain_mm)
    return value === null ? '未提供' : `${value.toFixed(1)} mm`
})

const peakInfo = computed(() => {
    const values = props.frames.map((frame) => frame.level).filter((value) => Number.isFinite(value))
    if (!values.length) return null
    const peak = Math.max(...values)
    const flood = Number(props.levels?.flood_limit_level)
    let overMs = 0
    if (Number.isFinite(flood)) {
        for (let i = 1; i < props.frames.length; i += 1) {
            const previous = props.frames[i - 1]
            const current = props.frames[i]
            const from = parseTs(previous.ts)
            const to = parseTs(current.ts)
            if (!Number.isFinite(from) || !Number.isFinite(to)) continue
            if ((Number(previous.level) + Number(current.level)) / 2 > flood) {
                overMs += Math.max(0, to - from)
            }
        }
    }
    return { peak, overHours: overMs / 3_600_000, over: Number.isFinite(flood) && peak > flood }
})

const COLLAPSE_KEY = 'ros_twin_level_panel'
const collapsed = ref(readCollapsed())
const chartEl = ref(null)
const chartWidth = ref(636)
let observer = null

function readCollapsed() {
    try {
        return window.localStorage.getItem(COLLAPSE_KEY) === 'collapsed'
    } catch {
        return false
    }
}

function toggleCollapsed() {
    collapsed.value = !collapsed.value
    try {
        window.localStorage.setItem(COLLAPSE_KEY, collapsed.value ? 'collapsed' : 'expanded')
    } catch {
        /* 隐私模式下不记忆折叠状态，不影响面板本身 */
    }
}

function attach(el) {
    if (!el) return
    chartWidth.value = Math.max(240, el.clientWidth || 636)
    if (typeof ResizeObserver !== 'function') return
    observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect?.width
        if (Number.isFinite(width) && width > 0) chartWidth.value = Math.max(240, width)
    })
    observer.observe(el)
}

watch(chartEl, (el, previous) => {
    if (previous) {
        observer?.disconnect()
        observer = null
    }
    attach(el)
})
onBeforeUnmount(() => observer?.disconnect())

const floodLimit = computed(() => numberOrNull(props.levels?.flood_limit_level))
const crestElevation = computed(() => numberOrNull(props.levels?.crest_elevation))
const levelText = computed(() => (Number.isFinite(props.level) ? `${props.level.toFixed(2)} m` : '暂无水位'))
const floodText = computed(() => (floodLimit.value === null ? '未登记' : floodLimit.value.toFixed(2)))
const margin = computed(() => {
    if (floodLimit.value === null || !Number.isFinite(props.level)) return null
    return props.level - floodLimit.value
})
const marginTone = computed(() => {
    if (margin.value === null) return 'normal'
    if (margin.value >= 0) return 'danger'
    if (margin.value >= -0.5) return 'warn'
    return 'normal'
})
const marginText = computed(() => {
    if (margin.value === null) return ''
    return margin.value >= 0 ? `超汛限 ${margin.value.toFixed(2)} m` : `距汛限 ${Math.abs(margin.value).toFixed(2)} m`
})
const crestGap = computed(() => {
    if (crestElevation.value === null || !Number.isFinite(props.level)) return null
    return crestElevation.value - props.level
})

const currentFrame = computed(() => props.frames[props.index] || null)
const displayTime = computed(() => formatFrameTime(currentFrame.value?.ts))
const startLabel = computed(() => formatFrameTime(props.frames[0]?.ts))
const endLabel = computed(() => formatFrameTime(props.frames[props.frames.length - 1]?.ts))
const segment = computed(() => {
    const frame = currentFrame.value
    if (!frame) return 'none'
    if (frame.source === 'forecast') return 'forecast'
    if (props.index >= props.nowIndex) return 'live'
    return 'history'
})
const segmentLabel = computed(() => {
    const time = displayTime.value
    if (segment.value === 'forecast') return `预报帧 · ${time}`
    if (segment.value === 'live') return props.active ? `定位到实时 · ${time}` : '实时'
    if (segment.value === 'history') return `历史帧 · ${time}`
    return '无数据'
})
// 收起态没有徽标，时间要自己说明是"最近实测"还是"定位到的某一帧"。
const stripTime = computed(() => {
    if (segment.value === 'forecast') return `预报帧 ${displayTime.value}`
    if (props.active) return displayTime.value
    return `最近 ${displayTime.value}`
})
const footNote = computed(() => {
    if (props.hasForecast) return `${props.spanLabel} · 预报段为留痕数据 · 非专业洪水预报，不得作为调度依据`
    if (props.frames.length) return `${props.spanLabel} · 历史帧按平台实际采集点排列，不插值、不补造缺测`
    return ''
})
const panelNote = computed(() => {
    const issued = props.forecast?.issued_at ? formatFrameTime(props.forecast.issued_at) : '未知'
    if (props.hasForecast) {
        return `预报段来自 ${issued} 发布的预报留痕（${props.forecast?.rain_source || '雨量来源未记录'}）；非专业洪水预报，不得作为调度依据。`
    }
    if (props.forecast?.available) return '最近一次预报的过程点全部落在实测数据之前，不进入未来段；历史帧不插值、不补造缺测。'
    return `当前只有实测过程线：${props.forecast?.reason || '暂无预报留痕'}。`
})

// 曲线按平台实际采样点连成多段：缺测处断开，不插值。
const chart = computed(() => {
    const frame = props.compact ? { l: 4, r: 70, t: 6, b: 15 } : { l: 4, r: 70, t: 8, b: 18 }
    const h = props.compact ? 88 : 104
    const w = chartWidth.value
    const plotW = Math.max(40, w - frame.l - frame.r)
    const plotH = Math.max(30, h - frame.t - frame.b)
    const empty = { empty: true, w, h, plotW, plotH, ...frame }

    const points = props.frames.map((item) => ({
        t: parseTs(item.ts),
        v: Number(item.level),
        source: item.source === 'forecast' ? 'forecast' : 'history',
    }))
    const timed = points.filter((point) => Number.isFinite(point.t))
    const values = points.map((point) => point.v).filter((value) => Number.isFinite(value))
    if (timed.length < 2 || !values.length) return empty

    const tMin = timed[0].t
    const tMax = timed[timed.length - 1].t
    if (!(tMax > tMin)) return empty

    let lo = Math.min(...values) - 0.12
    let hi = Math.max(...values) + 0.12
    // 汛限离过程线足够近时才纳入纵轴，否则不为了凑参考线把曲线压平。
    const span = Math.max(0.2, hi - lo)
    if (floodLimit.value !== null) {
        if (floodLimit.value > hi && floodLimit.value - hi <= span * 0.45) hi = floodLimit.value + 0.06
        else if (floodLimit.value < lo && lo - floodLimit.value <= span * 0.45) lo = floodLimit.value - 0.06
    }

    const x = (t) => frame.l + ((t - tMin) / (tMax - tMin)) * plotW
    const y = (v) => frame.t + plotH - ((v - lo) / (hi - lo)) * plotH

    const runs = (source) => {
        const out = []
        let current = []
        for (const point of points) {
            const usable = point.source === source && Number.isFinite(point.t) && Number.isFinite(point.v)
            if (!usable) {
                if (current.length > 1) out.push(current)
                current = []
                continue
            }
            current.push([x(point.t), y(point.v)])
        }
        if (current.length > 1) out.push(current)
        return out
    }
    const toPoints = (run) => run.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ')
    const toArea = (run) => {
        const line = toPoints(run)
        const [first] = run
        const last = run[run.length - 1]
        return `M${first[0].toFixed(1)},${(frame.t + plotH).toFixed(1)} L${line.split(' ').join(' L')} L${last[0].toFixed(1)},${(frame.t + plotH).toFixed(1)} Z`
    }

    const historyRuns = runs('history')
    const forecastRuns = runs('forecast')
    const indexTime = parseTs(currentFrame.value?.ts)
    const nowTime = parseTs(props.frames[props.nowIndex]?.ts)
    const forecastStart = forecastRuns.length ? forecastRuns[0][0][0] : null
    const playFrame = props.frames[props.index]
    const playDot = Number.isFinite(playFrame?.level) && Number.isFinite(indexTime)
        ? [x(indexTime), y(playFrame.level)]
        : null

    const bandPoints = []
    const band = props.forecast?.uncertainty
    if (band?.available && Array.isArray(props.forecast.predicted)) {
        props.forecast.predicted.forEach((point, i) => {
            const time = parseTs(point.ts)
            const lowerValue = Number(band.lower?.[i])
            const upperValue = Number(band.upper?.[i])
            if (!Number.isFinite(time) || !Number.isFinite(lowerValue) || !Number.isFinite(upperValue)) return
            if (time < tMin || time > tMax) return
            bandPoints.push([x(time), y(upperValue), y(lowerValue)])
        })
    }
    const bandPath = bandPoints.length > 1
        ? `M${bandPoints.map((dot) => `${dot[0].toFixed(1)},${dot[1].toFixed(1)}`).join(' L')}`
            + ` L${[...bandPoints].reverse().map((dot) => `${dot[0].toFixed(1)},${dot[2].toFixed(1)}`).join(' L')} Z`
        : null

    return {
        empty: false,
        w, h, plotW, plotH, ...frame,
        band: bandPath,
        floodY: floodLimit.value !== null && floodLimit.value >= lo && floodLimit.value <= hi ? y(floodLimit.value) : null,
        history: historyRuns.map(toPoints),
        forecast: forecastRuns.map(toPoints),
        areas: historyRuns.map(toArea),
        forecastFrom: forecastStart,
        nowX: Number.isFinite(nowTime) ? x(nowTime) : null,
        playX: Number.isFinite(indexTime) ? x(indexTime) : null,
        playDot,
    }
})

// 迷你趋势只画有效点，缺测处断开，和主曲线口径保持一致。
const sparkPaths = computed(() => {
    const points = props.frames.map((item) => ({ v: Number(item.level), t: parseTs(item.ts) }))
    const usable = points.filter((item) => Number.isFinite(item.v) && Number.isFinite(item.t))
    if (usable.length < 2) return []
    const lo = Math.min(...usable.map((item) => item.v))
    const hi = Math.max(...usable.map((item) => item.v))
    const tMin = usable[0].t
    const tMax = usable[usable.length - 1].t
    const runs = []
    let current = []
    for (const item of points) {
        if (!Number.isFinite(item.v) || !Number.isFinite(item.t)) {
            if (current.length > 1) runs.push(current)
            current = []
            continue
        }
        const px = tMax > tMin ? ((item.t - tMin) / (tMax - tMin)) * 120 : 0
        const py = 20 - ((item.v - lo) / (hi - lo || 1)) * 18
        current.push(`${px.toFixed(1)},${py.toFixed(1)}`)
    }
    if (current.length > 1) runs.push(current)
    return runs.map((run) => run.join(' '))
})

let dragging = false
function seekTo(clientX) {
    const el = chartEl.value
    if (!el || props.frames.length < 2) return
    const rect = el.getBoundingClientRect()
    const box = chart.value
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left - box.l) / box.plotW))
    const timed = props.frames.map((item) => parseTs(item.ts)).filter((t) => Number.isFinite(t))
    if (timed.length < 2) return
    const target = timed[0] + ratio * (timed[timed.length - 1] - timed[0])
    emit('seek', nearestFrameIndex(props.frames, target))
}
function onPointerDown(event) {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    dragging = true
    event.currentTarget.setPointerCapture?.(event.pointerId)
    seekTo(event.clientX)
}
function onPointerMove(event) {
    if (!dragging) return
    seekTo(event.clientX)
}
function onPointerUp(event) {
    dragging = false
    event.currentTarget.releasePointerCapture?.(event.pointerId)
}
function onKeydown(event) {
    const last = props.frames.length - 1
    if (last < 1) return
    const step = event.key === 'PageUp' || event.key === 'PageDown' ? 10 : 1
    let next = null
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = props.index - step
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = props.index + step
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    if (next === null) return
    event.preventDefault()
    emit('seek', Math.max(0, Math.min(last, next)))
}
function updateSpeed(event) {
    const value = Number(event.target.value)
    if (Number.isFinite(value)) emit('update:speed', value)
}

// Number(null) 与 Number('') 都是 0，未登记汛限会被当成 0 m，误报“超汛限”。
function numberOrNull(value) {
    if (value === null || value === undefined || value === '') return null
    const number = Number(value)
    return Number.isFinite(number) ? number : null
}
function formatNumber(value, digits) {
    return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: 0 })
}
</script>

<style scoped>
.rt-wl { position: relative; width: 100%; padding: 8px 13px 7px; color: #e5eeed; border: 1px solid rgba(179, 206, 207, .22); border-radius: 12px; background: rgba(11, 24, 34, .97); box-shadow: 0 8px 24px rgba(5, 15, 23, .24); font: 12px/1.45 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-wl *, .rt-wl *::before, .rt-wl *::after { box-sizing: border-box; }
.rt-wl-head, .rt-wl-strip { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.rt-wl-strip { align-items: center; }
.rt-wl h2 { margin: 0; flex: none; font-size: 11px; letter-spacing: .06em; color: #a3b6bb; font-weight: 600; }
.rt-wl-head strong, .rt-wl-strip strong { flex: none; color: #e8f8ff; font-size: 19px; font-variant-numeric: tabular-nums; }
.rt-wl-head span, .rt-wl-strip span { flex: none; font-size: 11px; color: #b5ddcf; }
.rt-wl-head span[data-tone='warn'], .rt-wl-strip span[data-tone='warn'] { color: #ffb454; }
.rt-wl-head span[data-tone='danger'], .rt-wl-strip span[data-tone='danger'] { color: #ff8787; }
.rt-wl-head .is-muted { color: #7e9199; }
.rt-wl-badge { margin-left: auto; padding: 1px 8px; border-radius: 999px; border: 1px solid rgba(179, 206, 207, .25); color: #a3b6bb !important; font-size: 10px !important; white-space: nowrap; }
.rt-wl-badge[data-active='true'] { color: #b5ddcf !important; border-color: #83bfae; background: #28483f; }
.rt-wl-badge[data-segment='forecast'] { color: #ffd7a3 !important; border-color: #ffb454; background: #4a361d; }
.rt-wl-badge[data-segment='history'] { color: #cfe3ea !important; border-color: #7aa6b8; background: #24333d; }
.rt-wl-btn { border: 1px solid rgba(179, 206, 207, .25); border-radius: 6px; background: #1b303e; color: #e5eeed; font: inherit; font-size: 11px; padding: 2px 9px; min-height: 24px; cursor: pointer; }
.rt-wl-btn:hover { border-color: #83bfae; }
.rt-wl-btn:focus-visible, .rt-wl-toggle:focus-visible { outline: 2px solid #83bfae; outline-offset: 3px; }
.rt-wl-toggle { flex: none; }
.rt-wl-chart { position: relative; margin: 2px 0 0; cursor: ew-resize; touch-action: none; }
.rt-wl-chart:focus-visible { outline: 2px solid #83bfae; outline-offset: 2px; border-radius: 4px; }
.rt-wl-svg { display: block; width: 100%; overflow: visible; }
.rt-wl-tick { font-size: 10px; fill: #6f838a; font-variant-numeric: tabular-nums; }
.rt-wl-tick-now { fill: #a9c0c6; }
.rt-wl-empty { margin: 22px 0; text-align: center; color: #7e9199; font-size: 11px; }
.rt-wl-stats { display: flex; flex-wrap: wrap; gap: 2px 16px; margin: 2px 0 0; padding: 0; list-style: none; }
.rt-wl-stats li { display: flex; align-items: baseline; gap: 5px; font-size: 10px; color: #7e9199; white-space: nowrap; }
.rt-wl-stats b { color: #d7f2ea; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; font-weight: 400; }
.rt-wl-stats .is-muted b { color: #7e9199; }
.rt-wl-actions { display: flex; align-items: center; gap: 8px; margin-top: 6px; min-width: 0; }
.rt-wl-actions button, .rt-wl-actions select { min-height: 26px; padding: 3px 9px; border: 1px solid rgba(179, 206, 207, .25); border-radius: 6px; background: #1b303e; color: #e5eeed; font: inherit; font-size: 11px; cursor: pointer; }
.rt-wl-actions button:hover:enabled { border-color: #83bfae; }
.rt-wl-actions button[aria-pressed='true'] { color: #b5ddcf; border-color: #83bfae; background: #28483f; }
.rt-wl-actions button:disabled { opacity: .45; cursor: not-allowed; }
.rt-wl-actions label { display: flex; align-items: center; gap: 5px; color: #a3b6bb; font-size: 10px; }
.rt-wl-actions button:focus-visible, .rt-wl-actions select:focus-visible { outline: 2px solid #83bfae; outline-offset: 2px; }
.rt-wl-stats li[data-tone='danger'] b { color: #ff8787; }
.rt-wl-stats li[data-tone='stale'] b { color: #9fb0b8; }
.rt-wl-scenarios { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 5px; padding-top: 5px; border-top: 1px solid rgba(179, 206, 207, .12); }
.rt-wl-scenarios button { min-height: 24px; padding: 2px 9px; border: 1px solid rgba(179, 206, 207, .25); border-radius: 6px; background: #1b303e; color: #e5eeed; font: inherit; font-size: 11px; cursor: pointer; }
.rt-wl-scenarios button:hover:enabled { border-color: #83bfae; }
.rt-wl-scenarios button:disabled { opacity: .45; cursor: not-allowed; }
.rt-wl-scenario-list { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 0; padding: 0; list-style: none; }
.rt-wl-scenario-list li { display: flex; align-items: baseline; gap: 4px; font-size: 10px; color: #a3b6bb; white-space: nowrap; }
.rt-wl-scenario-list b { color: #ffd7a3; font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums; }
.rt-wl-scenario-list b.is-muted { color: #7e9199; }
.rt-wl-scenario-note { flex-basis: 100%; margin: 0; color: #7e9199; font-size: 10px; }
.rt-wl-scenario-meta { flex-basis: 100%; margin: 0; color: #a3b6bb; font-size: 10px; }
.rt-wl-foot { margin-left: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #a3b6bb; font-size: 10px; }
.rt-wl.is-compact { padding: 6px 12px; }
.rt-wl.is-compact .rt-wl-head strong { font-size: 16px; }
.rt-wl.is-compact .rt-wl-actions button, .rt-wl.is-compact .rt-wl-actions select { min-height: 24px; }
.rt-wl.is-collapsed { padding: 8px 13px; }
.rt-wl.is-collapsed .rt-wl-strip strong { font-size: 16px; }
.rt-wl-time { color: #a3b6bb; font-size: 10px !important; font-variant-numeric: tabular-nums; }
.rt-wl-spark { flex: none; opacity: .9; }
</style>
