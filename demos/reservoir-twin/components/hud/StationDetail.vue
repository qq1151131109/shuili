<template>
    <aside class="rt-detail rt-panel" :data-tone="station.tone" data-testid="station-detail" aria-labelledby="rt-detail-title" @keydown.esc.stop="$emit('close')">
        <div class="rt-detail-head">
            <div><span class="rt-eyebrow">{{ mode === 'platform' ? '测点详情 / 平台实时' : '测点详情 / 模拟数据' }}</span><h2 id="rt-detail-title">{{ station.name }}</h2><p>{{ station.code }}</p></div>
            <button type="button" class="rt-btn rt-close" data-testid="close-detail" aria-label="关闭测点详情" @click="$emit('close')">×</button>
        </div>
        <div class="rt-detail-value"><b data-testid="detail-value">{{ displayValue }}</b><span>{{ displayUnit }}</span></div>
        <p class="rt-detail-tone">{{ toneLabel }}</p>
        <p v-if="pipePoint" class="rt-detail-sub" data-testid="detail-pressure">管内渗压 {{ formatNum(pipePoint.pressure_kpa) }} kPa · 压力水头 {{ formatNum(pipePoint.head_m) }} m</p>
        <dl v-if="pipeRows.length" class="rt-detail-meta rt-detail-pipe" data-testid="detail-pipe">
            <div v-for="row in pipeRows" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></div>
        </dl>
        <!-- 特征水位对比放在过程线之前：点开先看「现在水位在特征水位里算什么位置」，
             过程线和元数据其次；卡片可滚动，但首屏必须已经能看到柱状图。 -->
        <LevelReference v-if="reference" :reference="reference" />
        <!-- 渗压站下钻：所在断面的浸润线（设计线对比+逐测点差值），客户 2026-11-04 反馈第 2 条 -->
        <PhreaticPanel v-if="phreatic" :payload="phreatic" :sections="phreaticSections" :selected-section-id="phreaticSectionId" @select-section="$emit('select-section', $event)" />
        <!-- 闸门站下钻：开度标尺（0 点/最大开度）+ 全孔列表 + 出库合计流量，反馈第 4 条 -->
        <GatePanel v-if="gate" :payload="gate" />
        <!-- 渗流站下钻：量水堰示意 + 堰上水位/计算流量/阈值 -->
        <WeirPanel v-if="weir" :payload="weir" />
        <div class="rt-detail-chart" data-testid="detail-history" :data-samples="history.length">
            <div class="rt-chart-head"><span>{{ mode === 'platform' ? '平台近期过程线' : '本次演示过程线' }}</span><small>{{ history.length }} 个样本</small></div>
            <svg viewBox="0 0 260 72" preserveAspectRatio="none" class="rt-spark" role="img" :aria-label="`${station.name}过程线，${history.length}个演示状态点，最小${minText}，最大${maxText}${displayUnit}`">
                <path d="M0 20H260 M0 52H260" stroke="currentColor" stroke-opacity="0.12" stroke-dasharray="3 5" />
                <path :d="areaPath" :fill="toneColor" fill-opacity="0.08" />
                <polyline :points="linePoints" fill="none" :stroke="toneColor" stroke-width="1.8" stroke-linejoin="round" />
                <circle :cx="lastPoint.x" :cy="lastPoint.y" r="3" :fill="toneColor" />
            </svg>
            <div class="rt-chart-axis"><span>最小 {{ minText }}</span><span>最大 {{ maxText }}</span></div>
        </div>
        <dl class="rt-detail-meta">
            <div v-if="station.location"><dt>位置</dt><dd data-testid="detail-location">{{ station.location }}</dd></div>
            <div><dt>{{ mode === 'platform' ? '预警阈值' : '情景阈值' }}</dt><dd>{{ thresholdText }}</dd></div>
            <div><dt>读数更新于</dt><dd data-testid="detail-updated-at">{{ updatedAt }}</dd></div>
            <div v-if="station.platformId"><dt>平台站码</dt><dd data-testid="detail-code">{{ station.code }}</dd></div>
            <div v-if="station.stale || station.qualityNote"><dt>数据状态</dt><dd data-testid="detail-quality">{{ station.qualityNote || staleText }}</dd></div>
            <div v-if="station.videoCompare"><dt>视频水尺</dt><dd data-testid="detail-video-compare">{{ videoCompareText }}</dd></div>
            <div><dt>数据来源</dt><dd>{{ station.source || (mode === 'platform' ? '平台 API' : '本地演示计算') }}</dd></div>
        </dl>
        <dl v-if="evidence.length" class="rt-detail-meta rt-detail-evidence" data-testid="detail-evidence">
            <div v-for="row in evidence" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></div>
        </dl>
        <p v-if="station.description" class="rt-detail-description" data-testid="detail-description">{{ station.description }}</p>
        <p class="rt-detail-note">{{ mode === 'platform'
            ? '读数来自平台 API，过程线为平台最近样本。'
            : '过程线记录本次情景；切换阶段继续保留，恢复起点或手动重设水位后重新开始。' }}</p>
        <button type="button" class="rt-btn rt-detail-scene" data-testid="detail-view-scene" @click="$emit('view-scene')">回到场景查看测点</button>
    </aside>
</template>

<script setup>
import { computed } from 'vue'
import LevelReference from './LevelReference.vue'
import PhreaticPanel from './PhreaticPanel.vue'
import GatePanel from './GatePanel.vue'
import WeirPanel from './WeirPanel.vue'
const props = defineProps({
    station: { type: Object, required: true },
    history: { type: Array, default: () => [] },
    limits: { type: Object, default: () => ({}) },
    updatedAt: { type: String, default: '' },
    mode: { type: String, default: 'demo' },
    /** 特征水位对比数据（platformMode + 选中库水位站时由页面传入），null 不渲染 */
    reference: { type: Object, default: null },
    /** 所在断面浸润线数据（platformMode + 选中渗压站时由页面传入），null 不渲染 */
    phreatic: { type: Object, default: null },
    /** 可选断面列表与当前选择（多断面切换） */
    phreaticSections: { type: Array, default: () => [] },
    phreaticSectionId: { type: Number, default: null },
    /** 闸门开度面板数据（platformMode + 选中闸门站时由页面传入），null 不渲染 */
    gate: { type: Object, default: null },
    /** 量水堰数据（platformMode + 选中渗流站时由页面传入），null 不渲染 */
    weir: { type: Object, default: null },
})
defineEmits(['close', 'view-scene', 'select-section'])
const toneColor = computed(() => props.station.tone === 'danger' ? '#e9a49a' : props.station.tone === 'warn' ? '#ddbc86' : props.station.tone === 'stale' ? '#9fb0b8' : '#83bfae')
const staleText = computed(() => {
    const age = props.station.dataAgeMinutes
    return Number.isFinite(age) ? `数据 ${age < 60 ? `${Math.round(age)} 分钟` : `${(age / 60).toFixed(1)} 小时`}前，非实时` : '数据陈旧或离线'
})
const toneLabel = computed(() => {
    if (props.mode === 'platform') {
        if (props.station.tone === 'stale') return '平台读数 · 陈旧或离线'
        return props.station.tone === 'danger' ? '平台预警 · 严重/特别严重'
            : props.station.tone === 'warn' ? '平台预警 · 一般/较重' : '平台读数 · 正常'
    }
    return props.station.tone === 'danger' ? '情景告警 · 超出演示高阈值'
        : props.station.tone === 'warn' ? '情景告警 · 超出演示关注值' : '演示读数 · 阈值内'
})
const values = computed(() => {
    const base = Number(pipePoint.value?.elevation ?? props.station.platform?.elevation)
    const raw = props.history.length ? props.history : [props.station.value]
    // 渗压站过程线跟随主值：kPa 换算成测压管水位（m），否则主值与曲线单位不一致。
    if (isPiezometer.value && Number.isFinite(base)) {
        return raw.map((value) => Number(value) / 9.80665 + base)
    }
    return raw
})
const points = computed(() => {
    const min = Math.min(...values.value)
    const max = Math.max(...values.value)
    const span = max - min
    return values.value.map((value, index) => ({
        x: values.value.length === 1 ? 260 : index / (values.value.length - 1) * 260,
        y: span === 0 ? 36 : 64 - (value - min) / span * 54,
    }))
})
const linePoints = computed(() => points.value.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '))
const areaPath = computed(() => `M${points.value[0].x},72 L${points.value.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' L')} L260,72 Z`)
const lastPoint = computed(() => points.value[points.value.length - 1])
const minText = computed(() => Math.min(...values.value).toFixed(props.station.decimals ?? 2))
const maxText = computed(() => Math.max(...values.value).toFixed(props.station.decimals ?? 2))
const limitText = computed(() => props.limits?.warn === undefined ? '未设置' : `${props.limits.warn} / ${props.limits.danger} ${props.station.unit}`)
const thresholdText = computed(() => {
    if (props.mode !== 'platform') return limitText.value
    const point = pipePoint.value
    if (point && point.warn_elevation != null) {
        return `${formatNum(point.warn_elevation)} m（渗压 ${formatNum(point.warn_pressure_kpa)} kPa）`
    }
    const threshold = props.station.platform?.threshold
    if (threshold != null) {
        return `${formatNum(threshold)} ${props.station.unit || ''}`.trim()
    }
    return '见平台预警规则'
})

// 渗压站按测压管水位表达：主值取断面浸润线里本站的 water_elevation（m），
// kPa 降为辅助行。没有断面数据时退回平台原始读数，不凭空换算。
const isPiezometer = computed(() => props.station.kind === 'seep' || props.station.metric === 'pore_pressure')
const pipePoint = computed(() => {
    if (!isPiezometer.value || !props.phreatic) return null
    const platformId = props.station.platformId
    const points = props.phreatic.points || []
    if (!points.length) return null
    if (platformId === null || platformId === undefined) return points[0]
    return points.find((item) => Number(item.station_id) === Number(platformId)) || null
})
const displayValue = computed(() => {
    const point = pipePoint.value
    if (point && Number.isFinite(Number(point.water_elevation))) return formatNum(point.water_elevation)
    return props.station.text
})
const displayUnit = computed(() => (pipePoint.value && Number.isFinite(Number(pipePoint.value.water_elevation)) ? 'm' : props.station.unit))
const pipeRows = computed(() => {
    const point = pipePoint.value
    if (!point) return []
    const rows = []
    if (point.pipe_top_elevation != null) rows.push({ label: '管口高程', value: `${formatNum(point.pipe_top_elevation)} m` })
    if (point.pipe_bottom_elevation != null) rows.push({ label: '管底高程', value: `${formatNum(point.pipe_bottom_elevation)} m` })
    if (point.pipe_top_elevation != null && point.pipe_bottom_elevation != null) {
        rows.push({ label: '管深', value: `${formatNum(Number(point.pipe_top_elevation) - Number(point.pipe_bottom_elevation))} m` })
    }
    if (point.water_depth_m != null) rows.push({ label: '管内水深', value: `${formatNum(point.water_depth_m)} m` })
    if (point.sensor_depth_m != null) rows.push({ label: '传感器埋深', value: `${formatNum(point.sensor_depth_m)} m` })
    if (point.warn_elevation != null) rows.push({ label: '预警高程', value: `${formatNum(point.warn_elevation)} m（${formatNum(point.warn_pressure_kpa)} kPa）` })
    if (props.phreatic?.section?.name) rows.push({ label: '所在断面', value: props.phreatic.section.name })
    if (point.offset_m != null) rows.push({ label: '沿断面位置', value: `${formatNum(point.offset_m)} m` })
    return rows
})
function formatNum(value) {
    const number = Number(value)
    return Number.isFinite(number) ? number.toFixed(2) : '—'
}
// 证据链：站码、基面、精度、仪器与最近样本时序，回答“这个数从哪来”。
const evidence = computed(() => {
    const platform = props.station.platform
    if (!platform) return []
    const rows = []
    const lineage = platform.lineage || {}
    if (lineage.telemetry_code) rows.push({ label: '遥测站码', value: lineage.telemetry_code })
    if (lineage.datum) rows.push({ label: '高程基面', value: lineage.datum })
    if (platform.elevation != null) rows.push({ label: '站址高程', value: `${platform.elevation} m` })
    if (lineage.accuracy) rows.push({ label: '标称精度', value: lineage.accuracy })
    const instrument = platform.instrument
    if (instrument) {
        const parts = [instrument.name, instrument.model, instrument.serial_no].filter(Boolean)
        rows.push({ label: '仪器', value: parts.join(' / ') || '已登记' })
        if (instrument.calibration_valid_until) {
            rows.push({ label: '检定有效期', value: instrument.calibration_valid_until })
        }
    }
    if (lineage.latest_sample_ts) {
        rows.push({ label: '最近样本', value: `${lineage.latest_sample_ts}${lineage.latest_sample_quality ? `（${lineage.latest_sample_quality}）` : ''}` })
    }
    return rows
})

const videoCompareText = computed(() => {
    const item = props.station.videoCompare
    if (!item) return ''
    const video = item.videoValue == null ? '无读数' : `${Number(item.videoValue).toFixed(2)} m`
    const sensor = item.sensorValue == null ? '无读数' : `${Number(item.sensorValue).toFixed(2)} m`
    return `视频 ${video} · 传感器 ${sensor} · 差 ${item.diffText}（${item.badge}）`
})
</script>
