<template>
    <details class="rt-panel rt-flood" data-testid="flood-panel" :open="open" @toggle="open = $event.target.open">
        <summary class="rt-panel-head">
            <div>
                <h2>洪水演进</h2>
                <p>坝下断面到达与淹没范围（简化）</p>
            </div>
            <span class="rt-small-badge" :data-tone="state.playing ? 'warn' : 'normal'">{{ statusText }}</span>
        </summary>
        <div class="rt-flood-body">
            <div class="rt-flood-row">
                <label class="rt-field">泄量（m³/s，留空按现状自动）
                    <input v-model="releaseInput" type="number" min="0" max="5000" step="10" placeholder="按现状自动" aria-label="演进泄量 m³/s" />
                </label>
            </div>
            <div class="rt-flood-actions">
                <button type="button" class="rt-btn" data-testid="flood-start" :disabled="state.loading" @click="start">
                    {{ state.data ? '重新计算' : '开始演进' }}
                </button>
                <button type="button" class="rt-btn" data-testid="flood-toggle" :disabled="!state.data?.available" @click="$emit('toggle')">
                    {{ state.playing ? '暂停' : '播放' }}
                </button>
                <button type="button" class="rt-btn" data-testid="flood-stop" :disabled="!state.data" @click="$emit('stop')">退出</button>
            </div>
            <p v-if="state.loading" class="rt-flood-status">正在按当前泄量与断面参数计算…</p>
            <p v-if="state.error" class="rt-flood-error" role="alert">{{ state.error }}</p>

            <template v-if="state.data">
                <template v-if="state.data.available">
                    <div class="rt-flood-time">
                        <input type="range" min="0" :max="horizon" step="0.5" :value="state.timeMin" aria-label="演进时间" @input="$emit('time', Number($event.target.value))" />
                        <span>{{ Math.round(state.timeMin) }} / {{ Math.round(horizon) }} min</span>
                    </div>
                    <dl class="rt-flood-summary">
                        <div><dt>泄量</dt><dd>{{ state.data.release_m3s }} m³/s<small>{{ releaseSource }}</small></dd></div>
                        <div><dt>坝下水深</dt><dd>{{ state.data.peak_depth_m }} m</dd></div>
                        <div><dt>洪峰速度</dt><dd>{{ state.data.summary.front_speed_kmh }} km/h</dd></div>
                        <div><dt>演进长度</dt><dd>{{ state.data.summary.reach_km }} km</dd></div>
                    </dl>
                    <table class="rt-flood-table" data-testid="flood-sections">
                        <thead><tr><th>距坝</th><th>到达</th><th>峰值水深</th></tr></thead>
                        <tbody>
                            <tr v-for="section in state.data.sections" :key="section.index" :data-arrived="section.arrival_min <= state.timeMin">
                                <td>{{ (section.distance_m / 1000).toFixed(1) }} km</td>
                                <td>{{ section.arrival_min }} min</td>
                                <td>{{ section.peak_depth_m }} m</td>
                            </tr>
                        </tbody>
                    </table>
                </template>
                <p v-else class="rt-flood-error" data-testid="flood-unavailable">{{ state.data.reason }}</p>
                <ul class="rt-flood-warnings">
                    <li v-for="warning in state.data.warnings || []" :key="warning">{{ warning }}</li>
                </ul>
                <p class="rt-flood-note">{{ state.data.note }} {{ state.data.decision_note }}</p>
            </template>
            <p v-else class="rt-flood-note">按平台泄流曲线与当前水位计算坝下泄量；没有曲线时请手工填写泄量。三维里的淹没范围由本地示意地形与断面水深求交，不是实测淹没线。</p>
        </div>
    </details>
</template>

<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
    state: { type: Object, required: true },
})
const emit = defineEmits(['start', 'toggle', 'stop', 'time'])
const open = ref(false)
const releaseInput = ref('')

const statusText = computed(() => {
    if (props.state.loading) return '计算中'
    if (props.state.playing) return '演进中'
    if (props.state.data?.available) return `已算 ${props.state.data.sections?.length || 0} 个断面`
    if (props.state.data) return '不可用'
    return '未开始'
})
const horizon = computed(() => {
    const sections = props.state.data?.sections || []
    const last = sections.length ? Number(sections[sections.length - 1].arrival_min) : 0
    return Math.max(10, Math.ceil(last + 6))
})
const releaseSource = computed(() => {
    const map = { 'rating-curve': '按水位—流量曲线', manual: '手工输入', unconfigured: '未配置曲线', zero: '泄量为 0' }
    return map[props.state.data?.release_source] || ''
})

function start() {
    const value = Number(releaseInput.value)
    emit('start', Number.isFinite(value) && value > 0 ? value : null)
}
</script>
