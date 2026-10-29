<template>
    <aside class="rt-stations rt-panel" :class="{ 'is-collapsed': collapsed }" data-testid="station-list" aria-labelledby="rt-stations-title">
        <div class="rt-panel-head">
            <div><h2 id="rt-stations-title">水情监测</h2><p>{{ stations.length }} 个{{ mode === 'platform' ? '监测点' : '演示测点' }}</p></div>
            <button type="button" class="rt-btn rt-stations-toggle" :aria-expanded="!collapsed" aria-controls="rt-station-items" @click="collapsed = !collapsed">{{ collapsed ? '展开' : '收起' }}</button>
        </div>
        <div class="rt-station-groups" role="group" aria-label="测点分组">
            <button id="rt-stations-key" type="button" :aria-pressed="group === 'key'" aria-controls="rt-station-items" @click="group = 'key'">关键 {{ keyStations.length }} 项</button>
            <button id="rt-stations-more" type="button" :aria-pressed="group === 'more'" aria-controls="rt-station-items" @click="group = 'more'">更多 {{ moreStations.length }} 项<span v-if="moreAlarmCount" class="rt-station-alarm-count"> · {{ moreAlarmCount }} 告警</span></button>
        </div>
        <div id="rt-station-items" class="rt-station-list" role="group" :aria-labelledby="group === 'key' ? 'rt-stations-key' : 'rt-stations-more'">
            <button
                v-for="station in visibleStations"
                :key="station.id"
                type="button"
                class="rt-station"
                :class="{ 'is-active': selectedId === station.id }"
                :data-tone="station.tone"
                :data-stale="station.stale ? '1' : null"
                :data-testid="`station-${station.id}`"
                :aria-pressed="selectedId === station.id"
                :aria-label="`${station.name} ${station.text} ${station.unit}，${station.source || '数据来源未提供'}，${toneText(station)}，查看详情`"
                @click="$emit('select', station.id)"
            >
                <span class="rt-station-meta"><b>{{ station.name }}</b><small :title="station.source">{{ station.source || '数据来源未提供' }}</small></span>
                <span class="rt-station-value">{{ station.text }}<small>{{ station.unit }}</small></span>
                <span class="rt-station-dot" aria-hidden="true" />
            </button>
        </div>
        <p class="rt-panel-foot">{{ mode === 'platform' ? `平台 API · ${updatedAt || '等待数据'}` : (playing ? '演示计算 · 每秒推进 5 分钟' : '模拟快照 · 播放后更新') }}<span v-if="group === 'more'"> · 其余平台测站</span></p>
    </aside>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
const props = defineProps({
    stations: { type: Array, default: () => [] },
    selectedId: { type: String, default: '' },
    playing: { type: Boolean, default: false },
    mode: { type: String, default: 'demo' },
    updatedAt: { type: String, default: '' },
})
defineEmits(['select'])
/** 灰态单独说，不要笼统归到“平台预警”里。 */
function toneText(station) {
    if (station.tone === 'stale') return props.mode === 'platform' ? '数据陈旧或离线' : '数据待更新'
    if (station.tone === 'warn' || station.tone === 'danger') return props.mode === 'platform' ? '平台预警' : '情景告警'
    return props.mode === 'platform' ? '平台正常' : '情景正常'
}
// 仅对列表视图分组，保持 stations 中实体顺序和每一条原始读数不变。
const keyIds = ['level', 'tailwater', 'gate', 'disp', 'seepage', 'seep']
const group = ref('key')
const collapsed = ref(false)
const keyStations = computed(() => keyIds.map((id) => props.stations.find((station) => station.id === id)).filter(Boolean))
const moreStations = computed(() => props.stations.filter((station) => !keyIds.includes(station.id)))
const visibleStations = computed(() => group.value === 'key' ? keyStations.value : moreStations.value)
const moreAlarmCount = computed(() => moreStations.value.filter((station) => station.tone === 'warn' || station.tone === 'danger').length)
watch(() => props.selectedId, (id) => {
    if (id && props.stations.some((station) => station.id === id)) {
        group.value = keyIds.includes(id) ? 'key' : 'more'
        collapsed.value = false
    }
})
</script>
