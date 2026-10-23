<template>
    <aside class="rt-stations rt-panel" data-testid="station-list" aria-labelledby="rt-stations-title">
        <div class="rt-panel-head">
            <div><h2 id="rt-stations-title">水情监测</h2><p>{{ stations.length }} 个演示测点</p></div>
            <span class="rt-small-badge">{{ playing ? '演算中' : '已暂停' }}</span>
        </div>
        <div class="rt-station-list">
            <button
                v-for="(station, index) in stations"
                :key="station.id"
                type="button"
                class="rt-station"
                :class="{ 'is-active': selectedId === station.id }"
                :data-tone="station.tone"
                :data-testid="`station-${station.id}`"
                :aria-pressed="selectedId === station.id"
                :aria-label="`${station.name} ${station.text} ${station.unit}，${station.tone === 'normal' ? '情景正常' : '情景告警'}，查看详情`"
                @click="$emit('select', station.id)"
            >
                <span class="rt-station-index" aria-hidden="true">{{ String(index + 1).padStart(2, '0') }}</span>
                <span class="rt-station-meta"><b>{{ station.name }}</b><small>{{ station.code }}</small></span>
                <span class="rt-station-value">{{ station.text }}<small>{{ station.unit }}</small></span>
                <span class="rt-station-dot" aria-hidden="true" />
            </button>
        </div>
        <p class="rt-panel-foot">{{ playing ? '演示计算 · 每秒推进 1 分钟' : '模拟快照 · 播放后更新' }}</p>
    </aside>
</template>

<script setup>
defineProps({
    stations: { type: Array, default: () => [] },
    selectedId: { type: String, default: '' },
    playing: { type: Boolean, default: false },
})
defineEmits(['select'])
</script>
