<template>
    <aside class="rt-replay" data-testid="replay-panel" :data-active="active" :data-playing="playing" aria-label="平台水位回放">
        <div class="rt-replay-head">
            <div>
                <h2>水位回放</h2>
                <p>{{ spanLabel }} · {{ active ? `回放 ${displayTime}` : '平台实时快照' }}</p>
            </div>
            <span class="rt-replay-badge" :data-active="active">{{ active ? (playing ? '回放中' : '已暂停') : '实时' }}</span>
        </div>
        <div class="rt-replay-value">
            <strong>{{ level === null ? '暂无数据' : `${level.toFixed(2)} m` }}</strong>
            <span v-if="level !== null && floodLimit !== null" :data-tone="tone">
                {{ level >= floodLimit ? `超汛限 ${(level - floodLimit).toFixed(2)} m` : `低于汛限 ${(floodLimit - level).toFixed(2)} m` }}
            </span>
            <span v-else>汛限未登记</span>
        </div>
        <input
            data-testid="replay-range"
            type="range"
            min="0"
            :max="Math.max(0, frames.length - 1)"
            step="1"
            :value="index"
            :disabled="frames.length < 2"
            :aria-valuetext="`${displayTime} ${level === null ? '暂无水位' : `${level.toFixed(2)} 米`}`"
            @input="seek"
        />
        <div class="rt-replay-ticks" aria-hidden="true"><span>{{ frames.length ? startLabel : '—' }}</span><span>{{ frames.length ? endLabel : '—' }}</span></div>
        <div class="rt-replay-actions">
            <button type="button" data-testid="replay-toggle" :disabled="frames.length < 2" :aria-pressed="playing" @click="$emit('toggle')">{{ playing ? '暂停回放' : '播放回放' }}</button>
            <label>速度
                <select data-testid="replay-speed" :value="speed" @change="updateSpeed">
                    <option :value="1">1×</option>
                    <option :value="2">2×</option>
                    <option :value="4">4×</option>
                    <option :value="8">8×</option>
                </select>
            </label>
            <button type="button" data-testid="replay-live" :disabled="!active" @click="$emit('live')">回到实时</button>
        </div>
        <p class="rt-replay-note">回放来自平台快照 series，按真实时间顺序播放；不是整编后的历史曲线，不用于调度决策。</p>
    </aside>
</template>

<script setup>
import { computed } from 'vue'
import { formatFrameTime, toneForLevel } from '../../common/replay.js'

const props = defineProps({
    frames: { type: Array, default: () => [] },
    index: { type: Number, default: 0 },
    playing: { type: Boolean, default: false },
    speed: { type: Number, default: 2 },
    level: { type: Number, default: null },
    floodLimit: { type: Number, default: null },
    spanLabel: { type: String, default: '' },
    active: { type: Boolean, default: false },
})
const emit = defineEmits(['seek', 'toggle', 'live', 'update:speed'])
const displayTime = computed(() => formatFrameTime(props.frames[props.index]?.ts))
const startLabel = computed(() => formatFrameTime(props.frames[0]?.ts))
const endLabel = computed(() => formatFrameTime(props.frames[props.frames.length - 1]?.ts))
const tone = computed(() => toneForLevel(props.level, props.floodLimit))
function seek(event) {
    const value = Number(event.target.value)
    if (Number.isFinite(value)) emit('seek', Math.max(0, Math.min(props.frames.length - 1, Math.round(value))))
}
function updateSpeed(event) {
    const value = Number(event.target.value)
    if (Number.isFinite(value)) emit('update:speed', value)
}
</script>

<style scoped>
.rt-replay { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); z-index: 5; width: min(560px, calc(100% - 40px)); padding: 12px 14px; color: #e5eeed; border: 1px solid rgba(179,206,207,.25); border-radius: 12px; background: rgba(15,30,43,.96); box-shadow: 0 8px 24px rgba(5,15,23,.28); font: 12px/1.5 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-replay *, .rt-replay *::before, .rt-replay *::after { box-sizing: border-box; }
.rt-replay-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.rt-replay h2 { margin: 0; font-size: 13px; }
.rt-replay p { margin: 3px 0 0; color: #a3b6bb; font-size: 10px; }
.rt-replay-badge { flex: none; padding: 2px 7px; border-radius: 999px; color: #a3b6bb; border: 1px solid rgba(179,206,207,.25); font-size: 10px; }
.rt-replay-badge[data-active='true'] { color: #b5ddcf; border-color: #83bfae; background: #28483f; }
.rt-replay-value { display: flex; align-items: baseline; gap: 10px; margin: 7px 0 2px; }
.rt-replay-value strong { color: #e8f8ff; font-size: 26px; font-variant-numeric: tabular-nums; }
.rt-replay-value span { color: #b5ddcf; font-size: 11px; }
.rt-replay-value span[data-tone='danger'] { color: #ff8787; }
.rt-replay-value span[data-tone='warn'] { color: #ffb454; }
.rt-replay input[type='range'] { display: block; width: 100%; min-height: 34px; margin: 0; accent-color: #83bfae; cursor: pointer; }
.rt-replay input[type='range']:disabled { opacity: .45; cursor: not-allowed; }
.rt-replay-ticks { display: flex; justify-content: space-between; padding: 0 3px; color: #a3b6bb; font-size: 10px; font-variant-numeric: tabular-nums; }
.rt-replay-actions { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.rt-replay-actions label { margin-left: auto; color: #a3b6bb; font-size: 10px; }
.rt-replay button, .rt-replay select { min-height: 34px; padding: 4px 9px; border: 1px solid rgba(179,206,207,.25); border-radius: 6px; background: #1b303e; color: #e5eeed; font: inherit; cursor: pointer; }
.rt-replay button:hover:enabled { border-color: #83bfae; }
.rt-replay button[aria-pressed='true'] { color: #b5ddcf; border-color: #83bfae; background: #28483f; }
.rt-replay button:disabled { opacity: .45; cursor: not-allowed; }
.rt-replay button:focus-visible, .rt-replay select:focus-visible, .rt-replay input:focus-visible { outline: 2px solid #83bfae; outline-offset: 3px; }
.rt-replay-note { margin-top: 7px !important; line-height: 1.6; }
@media (max-width: 700px), (max-height: 640px) {
    .rt-replay { position: relative; inset: auto; transform: none; width: auto; margin: 10px; }
    .rt-replay button, .rt-replay select { min-height: 44px; }
}
</style>
