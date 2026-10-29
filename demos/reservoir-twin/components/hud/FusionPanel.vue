<template>
    <details class="rt-panel rt-fusion" data-testid="fusion-panel" :open="open" @toggle="open = $event.target.open">
        <summary class="rt-panel-head">
            <div>
                <h2>多站融合</h2>
                <p>{{ summaryText }}</p>
            </div>
            <span class="rt-small-badge" :data-tone="levelTone">{{ levelConfidenceText }}</span>
        </summary>
        <div class="rt-fusion-body">
            <div v-for="row in rows" :key="row.key" class="rt-fusion-row" :data-testid="`fusion-${row.key}`">
                <div class="rt-fusion-main">
                    <span>{{ row.label }}</span>
                    <b>{{ row.value }}<small>{{ row.unit }}</small></b>
                </div>
                <div class="rt-fusion-meter" :data-tone="row.tone">
                    <i :style="{ width: `${Math.round(row.confidence * 100)}%` }" />
                </div>
                <p>{{ row.detail }}</p>
                <ul v-if="row.series.length > 1">
                    <li v-for="item in row.series" :key="item.station_id" :data-outlier="item.outlier ? 'true' : null">
                        <span>{{ item.name }}</span>
                        <span>{{ item.value }} {{ row.unit }}</span>
                        <em>权重 {{ item.weight }}<template v-if="item.outlier"> · 离群降权</template></em>
                    </li>
                </ul>
            </div>
            <p v-if="!rows.length" class="rt-fusion-empty">暂无可融合的有效测站。</p>
            <p class="rt-fusion-note">{{ fusion?.note || '简化加权融合，只做多站一致性提示，不是专业数据同化，不替换单站观测。' }}</p>
        </div>
    </details>
</template>

<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
    fusion: { type: Object, default: null },
})
const open = ref(false)

const METRICS = [
    { key: 'water_level', label: '库水位', unit: 'm', digits: 2 },
    { key: 'rainfall', label: '雨量', unit: 'mm/h', digits: 1 },
    { key: 'pore_pressure', label: '坝体渗压', unit: 'kPa', digits: 1 },
]

const rows = computed(() => METRICS.map((metric) => {
    const item = props.fusion?.[metric.key]
    if (!item?.available) return null
    return {
        key: metric.key,
        label: metric.label,
        unit: item.unit || metric.unit,
        value: Number(item.value).toFixed(metric.digits),
        confidence: item.confidence,
        tone: item.confidence >= 0.7 ? 'normal' : item.confidence >= 0.4 ? 'warn' : 'danger',
        detail: `${item.stations} 站参与 · 最大离散 ${Number(item.spread).toFixed(metric.digits)} ${item.unit || metric.unit}`
            + (item.sigma != null ? ` · σ ${Number(item.sigma).toFixed(metric.digits)}` : '')
            + (item.outliers ? ` · ${item.outliers} 站离群降权` : ''),
        series: Array.isArray(item.series) ? item.series : [],
    }
}).filter(Boolean))

const levelRow = computed(() => rows.value.find((row) => row.key === 'water_level') || null)
const levelTone = computed(() => levelRow.value?.tone || 'normal')
const levelConfidenceText = computed(() => levelRow.value ? `置信 ${Math.round(levelRow.value.confidence * 100)}%` : '无数据')
const summaryText = computed(() => {
    if (!levelRow.value) return '暂无多站可融合'
    return `水位 ${levelRow.value.value} m · ${levelRow.value.detail}`
})
</script>
