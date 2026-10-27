<template>
    <div v-if="tone !== 'normal'" class="rt-alarm" :class="{ 'has-detail': hasDetail }" :data-tone="tone" data-testid="scenario-alarm" role="status">
        <span class="rt-alarm-mark" aria-hidden="true">!</span>
        <div><b>{{ mode === 'platform' ? '平台预警' : '情景告警' }}{{ tone === 'danger' && over > 0 ? ' · 高水位' : '' }}</b><span>{{ mode === 'platform'
            ? `平台水位 ${level.toFixed(2)} m · ${over > 0 ? `超汛限 ${over.toFixed(2)} m` : '存在未闭环预警或关注项'}`
            : `演示水位 ${level.toFixed(2)} m · 超汛限 ${over.toFixed(2)} m` }}</span><small>{{ mode === 'platform' ? '平台预警联动 · 不用于调度决策' : '仅展示阈值联动，不用于调度决策' }}</small></div>
    </div>
</template>

<script setup>
import { computed } from 'vue'
const props = defineProps({
    level: { type: Number, default: 0 },
    limit: { type: Number, default: 185 },
    tone: { type: String, default: 'normal' },
    hasDetail: { type: Boolean, default: false },
    mode: { type: String, default: 'demo' },
})
const over = computed(() => Math.max(0, props.level - props.limit))
</script>
