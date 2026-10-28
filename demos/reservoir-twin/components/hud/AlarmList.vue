<template>
    <aside v-if="alarms.length" class="rt-alarm-list rt-panel" data-testid="platform-alarm-list" aria-labelledby="rt-alarm-list-title">
        <div class="rt-panel-head">
            <div><h2 id="rt-alarm-list-title">平台预警</h2><p>{{ alarms.length }} 条未闭环 · 点击定位测点</p></div>
            <span class="rt-small-badge">平台</span>
        </div>
        <div class="rt-alarm-list-items">
            <button
                v-for="alarm in alarms"
                :key="alarm.id"
                type="button"
                class="rt-alarm-item"
                :data-level="alarm.level"
                data-testid="platform-alarm"
                :aria-label="`${levelLabel(alarm.level)}预警：${alarm.stationName || alarm.message}，点击在三维场景定位`"
                @click="$emit('select', alarm.stationId)"
            >
                <span class="rt-alarm-level">{{ levelLabel(alarm.level) }}</span>
                <span class="rt-alarm-copy"><b>{{ alarm.stationName || '未匹配测点' }}</b><small>{{ alarm.message }}</small></span>
                <span class="rt-alarm-time">{{ timeLabel(alarm.triggered_at) }}</span>
            </button>
        </div>
    </aside>
</template>

<script setup>
import { formatFrameTime } from '../../common/timeline.js'

defineProps({
    alarms: { type: Array, default: () => [] },
})
defineEmits(['select'])
const LEVELS = { 1: 'Ⅰ级', 2: 'Ⅱ级', 3: 'Ⅲ级', 4: 'Ⅳ级' }
function levelLabel(level) {
    return LEVELS[level] || `${level}级`
}
function timeLabel(ts) {
    return formatFrameTime(ts)
}
</script>

<style scoped>
.rt-alarm-list { max-height: 250px; overflow: hidden; display: flex; flex-direction: column; }
.rt-alarm-list .rt-panel-head { padding: 11px 14px 9px; }
.rt-alarm-list-items { min-height: 0; overflow-y: auto; scrollbar-width: thin; }
.rt-alarm-item { display: grid; grid-template-columns: auto 1fr auto; align-items: start; gap: 8px; width: 100%; padding: 9px 12px; border: 0; border-top: 1px solid rgba(179,206,207,.12); background: transparent; color: #e5eeed; text-align: left; font: inherit; cursor: pointer; }
.rt-alarm-item:hover, .rt-alarm-item:focus-visible { background: rgba(255,95,95,.1); outline: none; }
.rt-alarm-level { margin-top: 1px; padding: 1px 5px; border-radius: 4px; color: #ffb454; background: rgba(255,180,84,.14); font-size: 10px; white-space: nowrap; }
.rt-alarm-item[data-level='1'] .rt-alarm-level, .rt-alarm-item[data-level='2'] .rt-alarm-level { color: #ff8787; background: rgba(255,95,95,.14); }
.rt-alarm-copy { min-width: 0; }
.rt-alarm-copy b { display: block; overflow: hidden; color: #e8f8ff; font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.rt-alarm-copy small { display: block; margin-top: 2px; color: #a3b6bb; font-size: 10px; line-height: 1.45; }
.rt-alarm-time { color: #a3b6bb; font-size: 10px; white-space: nowrap; }
@media (max-width: 700px), (max-height: 640px) {
    .rt-alarm-list { max-height: 300px; }
    .rt-alarm-item { min-height: 44px; }
}
</style>
