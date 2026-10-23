<template>
    <div v-if="tone !== 'normal'" class="rt-alarm" :class="{ 'has-detail': hasDetail }" :data-tone="tone" data-testid="scenario-alarm" role="status">
        <span class="rt-alarm-mark" aria-hidden="true">!</span>
        <div><b>情景告警{{ tone === 'danger' ? ' · 高水位' : '' }}</b><span>演示水位 {{ level.toFixed(2) }} m · 超汛限 {{ over.toFixed(2) }} m</span><small>仅展示阈值联动，不用于调度决策</small></div>
    </div>
</template>

<script setup>
import { computed } from 'vue'
const props = defineProps({
    level: { type: Number, default: 0 },
    limit: { type: Number, default: 185 },
    tone: { type: String, default: 'normal' },
    hasDetail: { type: Boolean, default: false },
})
const over = computed(() => Math.max(0, props.level - props.limit))
</script>
