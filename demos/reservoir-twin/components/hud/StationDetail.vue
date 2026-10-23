<template>
    <aside class="rt-detail" :data-tone="station.tone">
        <div class="rt-detail-head">
            <div>
                <div class="rt-detail-title">{{ station.name }}</div>
                <div class="rt-detail-code">{{ station.code }}</div>
            </div>
            <button type="button" class="rt-close" aria-label="关闭详情" @click="$emit('close')">✕</button>
        </div>

        <div class="rt-detail-value">
            <span class="rt-detail-number">{{ station.text }}</span>
            <span class="rt-detail-unit">{{ station.unit }}</span>
            <span class="rt-detail-tone">{{ toneLabel }}</span>
        </div>

        <div class="rt-detail-chart">
            <div class="rt-chart-head">
                <span>近期过程线</span>
                <em>近 30 次采样</em>
            </div>
            <svg viewBox="0 0 260 64" preserveAspectRatio="none" class="rt-spark">
                <defs>
                    <linearGradient :id="gradientId" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" :stop-color="toneColor" stop-opacity="0.38" />
                        <stop offset="100%" :stop-color="toneColor" stop-opacity="0" />
                    </linearGradient>
                </defs>
                <path :d="areaPath" :fill="`url(#${gradientId})`" />
                <polyline :points="linePoints" fill="none" :stroke="toneColor" stroke-width="1.6" stroke-linejoin="round" />
                <circle :cx="lastPoint.x" :cy="lastPoint.y" r="2.6" :fill="toneColor" />
            </svg>
            <div class="rt-chart-axis">
                <span>{{ minText }}</span>
                <span>{{ maxText }}</span>
            </div>
        </div>

        <dl class="rt-detail-meta">
            <div><dt>告警阈值</dt><dd>{{ limitText }}</dd></div>
            <div><dt>数据接口</dt><dd>SL651 / JSON（演示）</dd></div>
            <div><dt>采集时间</dt><dd>{{ updatedAt }}</dd></div>
        </dl>

        <div class="rt-detail-note">演示数据，非真实测值</div>
    </aside>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
    station: { type: Object, required: true },
    history: { type: Array, default: () => [] },
    limits: { type: Object, default: () => ({}) },
    updatedAt: { type: String, default: '' },
})
defineEmits(['close'])

const gradientId = `rt-grad-${Math.random().toString(36).slice(2, 8)}`

const toneColor = computed(() => {
    if (props.station.tone === 'danger') return '#ff5f5f'
    if (props.station.tone === 'warn') return '#ffb454'
    return '#5fe3ff'
})

const toneLabel = computed(() => {
    if (props.station.tone === 'danger') return '红色预警'
    if (props.station.tone === 'warn') return '关注'
    return '正常'
})

const points = computed(() => {
    const data = props.history.length ? props.history : [props.station.value]
    const min = Math.min(...data)
    const max = Math.max(...data)
    const span = max - min || 1
    return data.map((value, index) => ({
        x: (index / Math.max(1, data.length - 1)) * 260,
        y: 60 - ((value - min) / span) * 52,
    }))
})

const linePoints = computed(() => points.value.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '))
const areaPath = computed(() => {
    const list = points.value
    if (!list.length) return ''
    return `M0,64 L${list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' L')} L260,64 Z`
})
const lastPoint = computed(() => points.value[points.value.length - 1] || { x: 260, y: 32 })

const decimals = computed(() => props.station.decimals ?? 2)
const minText = computed(() => Math.min(...(props.history.length ? props.history : [props.station.value])).toFixed(decimals.value))
const maxText = computed(() => Math.max(...(props.history.length ? props.history : [props.station.value])).toFixed(decimals.value))
const limitText = computed(() => {
    const limit = props.limits
    if (!limit || limit.warn === undefined) return '—'
    return `关注 ${limit.warn} · 预警 ${limit.danger}`
})
</script>

<style scoped>
.rt-detail {
    position: absolute;
    top: 92px;
    right: 16px;
    width: 300px;
    padding: 16px;
    border-radius: 16px;
    border: 1px solid rgba(95, 227, 255, 0.18);
    background: linear-gradient(180deg, rgba(5, 20, 30, 0.86), rgba(5, 18, 27, 0.68));
    backdrop-filter: blur(14px);
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.34);
    color: #dff5ff;
    z-index: 9;
}
.rt-detail[data-tone='warn'] {
    border-color: rgba(255, 180, 84, 0.35);
}
.rt-detail[data-tone='danger'] {
    border-color: rgba(255, 95, 95, 0.45);
}
.rt-detail-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
}
.rt-detail-title {
    font-size: 15px;
    font-weight: 600;
    letter-spacing: 0.5px;
}
.rt-detail-code {
    margin-top: 4px;
    font-size: 10px;
    font-family: 'SF Mono', Menlo, monospace;
    letter-spacing: 0.6px;
    color: rgba(150, 205, 224, 0.66);
}
.rt-close {
    width: 24px;
    height: 24px;
    border-radius: 8px;
    border: 1px solid rgba(95, 227, 255, 0.18);
    background: rgba(10, 38, 52, 0.5);
    color: rgba(190, 235, 250, 0.8);
    font-size: 11px;
    cursor: pointer;
    transition: all 0.16s ease;
}
.rt-close:hover {
    border-color: rgba(95, 227, 255, 0.5);
    color: #fff;
}
.rt-detail-value {
    display: flex;
    align-items: baseline;
    gap: 7px;
    margin: 14px 0 6px;
}
.rt-detail-number {
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 32px;
    font-weight: 700;
    color: #8fe9ff;
    letter-spacing: -0.5px;
    text-shadow: 0 0 22px rgba(95, 227, 255, 0.35);
}
.rt-detail[data-tone='warn'] .rt-detail-number {
    color: #ffc579;
    text-shadow: 0 0 22px rgba(255, 180, 84, 0.3);
}
.rt-detail[data-tone='danger'] .rt-detail-number {
    color: #ff9a9a;
    text-shadow: 0 0 22px rgba(255, 95, 95, 0.35);
}
.rt-detail-unit {
    font-size: 12px;
    color: rgba(170, 215, 230, 0.75);
}
.rt-detail-tone {
    margin-left: auto;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 10px;
    letter-spacing: 0.6px;
    border: 1px solid rgba(95, 227, 255, 0.3);
    background: rgba(20, 66, 84, 0.4);
    color: #a9ecff;
}
.rt-detail[data-tone='warn'] .rt-detail-tone {
    border-color: rgba(255, 180, 84, 0.4);
    background: rgba(70, 44, 10, 0.45);
    color: #ffc579;
}
.rt-detail[data-tone='danger'] .rt-detail-tone {
    border-color: rgba(255, 95, 95, 0.45);
    background: rgba(72, 14, 14, 0.5);
    color: #ff9a9a;
}
.rt-detail-chart {
    margin-top: 12px;
    padding: 10px 10px 6px;
    border-radius: 12px;
    border: 1px solid rgba(95, 227, 255, 0.1);
    background: rgba(4, 18, 26, 0.5);
}
.rt-chart-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10px;
    color: rgba(170, 215, 230, 0.8);
    letter-spacing: 0.5px;
}
.rt-chart-head em {
    font-style: normal;
    font-size: 9px;
    color: rgba(140, 190, 210, 0.5);
}
.rt-spark {
    width: 100%;
    height: 64px;
    margin-top: 6px;
    overflow: visible;
}
.rt-chart-axis {
    display: flex;
    justify-content: space-between;
    font-size: 8px;
    font-family: 'SF Mono', Menlo, monospace;
    color: rgba(140, 190, 210, 0.45);
}
.rt-detail-meta {
    margin: 12px 0 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.rt-detail-meta > div {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10px;
}
.rt-detail-meta dt {
    color: rgba(145, 196, 215, 0.6);
    letter-spacing: 0.4px;
}
.rt-detail-meta dd {
    margin: 0;
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 10px;
    color: rgba(205, 240, 252, 0.85);
}
.rt-detail-note {
    margin-top: 12px;
    padding-top: 9px;
    border-top: 1px dashed rgba(95, 227, 255, 0.12);
    font-size: 9px;
    letter-spacing: 0.5px;
    color: rgba(140, 190, 210, 0.45);
    text-align: center;
}
</style>
