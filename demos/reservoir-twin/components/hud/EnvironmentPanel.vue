<template>
    <aside class="rt-environment" data-testid="environment" :data-mode="mode" :data-status="weather.status" :data-time-mode="timeMode" aria-label="时间、天气与画质">
        <details ref="settings" class="rt-environment-settings" @keydown.esc.stop="collapse">
            <summary ref="toggle" class="rt-environment-toggle">
                <span>场景 · {{ timeLabel || '时间' }}<template v-if="daylight.phaseLabel"> · {{ daylight.phaseLabel }}</template> · {{ weatherLabel }}</span><small>{{ timeState }}</small>
                <span aria-hidden="true">设置</span>
            </summary>
            <div class="rt-environment-drawer">
                <div class="rt-environment-heading"><h2>时间与环境</h2><button type="button" aria-label="关闭环境设置" @click="collapse">收起</button></div>
                <fieldset class="rt-daylight-controls">
                    <legend>场景时间 <small>{{ timeState }}</small></legend>
                    <div class="rt-daylight-current"><span>{{ dateLabel || '当前日期' }}</span><output for="rt-time-minute">{{ timeLabel || '00:00' }}</output></div>
                    <p id="rt-daylight-location" class="rt-daylight-location">{{ locationLabel || '演示位置（实际站址待配置）' }}</p>
                    <label class="rt-daylight-range-label" for="rt-time-minute">24 小时时间轴 <small>00:00–23:59 · 每分钟</small></label>
                    <input id="rt-time-minute" data-testid="time-minute" type="range" min="0" max="1439" step="1" :value="timeMinute" :aria-valuetext="`${dateLabel} ${timeLabel}`" aria-describedby="rt-daylight-location" @input="updateMinute" />
                    <div class="rt-daylight-ticks" aria-hidden="true"><span v-for="hour in [0, 6, 12, 18, 24]" :key="hour">{{ hour }}</span></div>
                    <div class="rt-daylight-actions" role="group" aria-label="场景时间控制">
                        <button type="button" data-testid="time-live" :aria-pressed="timeMode === 'live'" @click="$emit('time-live')">{{ timeMode === 'live' ? '跟随当前' : '回当前' }}</button>
                        <button type="button" data-testid="time-play" :aria-pressed="timePlaying" @click="$emit('time-play')">{{ timePlaying ? '暂停' : '加速播放' }}</button>
                    </div>
                    <p class="rt-environment-note">{{ timeMode === 'live' ? '本地计算光照；加速播放时每秒推进 10 分钟。' : '光照每秒可推进 10 分钟；与水位推演、天气分别控制。' }}</p>
                </fieldset>
                <fieldset class="rt-weather-controls">
                    <legend>天气 <small>{{ mode === 'live' ? weatherState : '手动演示' }}</small></legend>
                    <div class="rt-environment-modes" role="group" aria-label="天气数据模式">
                        <button type="button" :aria-pressed="mode === 'manual'" @click="$emit('update:mode', 'manual')">手动演示</button>
                        <button type="button" data-testid="weather-live" :disabled="!canFollow" :aria-pressed="mode === 'live'" aria-describedby="rt-environment-status" @click="$emit('update:mode', 'live')">跟随天气</button>
                    </div>
                    <p v-if="!canFollow" class="rt-environment-notice">站址与天气源待配置，暂不可跟随天气；时间与光照仍可使用。</p>
                    <div class="rt-environment-conditions" role="group" aria-label="手动天气，点击即切回手动">
                        <button v-for="item in conditions" :key="item.value" type="button" :data-testid="`weather-${item.value}`" :aria-pressed="mode === 'manual' && weather.condition === item.value" @click="$emit('manual', { condition: item.value })">{{ item.label }}</button>
                    </div>
                    <p v-if="timeMode === 'manual' && mode === 'live'" class="rt-environment-notice" data-testid="time-weather-notice">{{ weather.source === 'live' ? '使用最近获取的天气条件，并非所选时间的历史天气或预报。' : '天气尚未获取，暂用演示条件；不会查询所选时间的历史天气或预报。' }}</p>
                    <p id="rt-environment-status" class="rt-environment-status" role="status" aria-live="polite">{{ status || fallbackStatus }}</p>
                    <p v-if="error" class="rt-environment-error" role="alert">{{ error }}</p>
                    <button v-if="mode === 'live'" type="button" class="rt-environment-refresh" :disabled="!canFollow || loading" @click="$emit('refresh')">{{ loading ? '正在更新…' : '刷新天气' }}</button>
                </fieldset>
                <label class="rt-environment-quality">场景画质
                    <select data-testid="quality-select" :value="quality" @change="$emit('update:quality', $event.target.value)">
                        <option value="auto">自适应</option><option value="balanced">流畅</option><option value="high">高清</option>
                    </select>
                </label>
                <div class="rt-environment-exposure">
                    <span>视图曝光</span>
                    <div class="rt-environment-segment" role="group" aria-label="视图曝光">
                        <button v-for="item in exposureOptions" :key="item.value" type="button" :data-testid="`exposure-${item.value}`" :aria-pressed="exposure === item.value" @click="$emit('update:exposure', item.value)">{{ item.label }}</button>
                    </div>
                </div>
                <p class="rt-environment-note">仅提亮视图，不改变时间、天气与测值。</p>
                <details class="rt-environment-info">
                    <summary>天气来源与接入说明</summary>
                    <dl class="rt-environment-meta">
                        <div><dt>数据源</dt><dd>{{ weather.source === 'live' ? (weather.sourceLabel || '站址天气服务') : '手动演示' }}</dd></div>
                        <div><dt>观测时间</dt><dd><time v-if="weather.observedAt" :datetime="weather.observedAt">{{ observedTime }}</time><span v-else>无实时观测</span></dd></div>
                        <div><dt>环境参数</dt><dd>云量 {{ weather.cloudCover }}% · 风 {{ weather.windSpeed }} m/s<span v-if="weather.temperature != null"> · {{ weather.temperature }} °C</span></dd></div>
                    </dl>
                    <p class="rt-environment-note">外部请求仅在点击跟随天气后发生，每 15 分钟刷新。Open-Meteo 免费接口仅供非商用开发评估；商用使用后端代理，密钥仅保存在服务端。站址默认待配置。</p>
                    <p class="rt-environment-note">降水仅影响场景环境，不改变模拟雨量站与水量推演。失败或过期时保留上次环境，不代表当前实况。</p>
                </details>
            </div>
        </details>
    </aside>
</template>

<script setup>
import { computed, ref } from 'vue'
import { WEATHER_CONDITIONS } from '../../data/weather.js'
const props = defineProps({
    weather: { type: Object, required: true },
    mode: { type: String, default: 'manual' },
    // 传入 composable 的 statusText，兼容简短 status token。
    status: { type: String, default: '' },
    error: { type: String, default: '' },
    canFollow: { type: Boolean, default: false },
    quality: { type: String, default: 'balanced' },
    exposure: { type: String, default: 'auto' },
    daylight: { type: Object, default: () => ({}) },
    timeMode: { type: String, default: 'live' },
    timePlaying: { type: Boolean, default: false },
    timeMinute: { type: Number, default: 0 },
    dateLabel: { type: String, default: '' },
    timeLabel: { type: String, default: '' },
    locationLabel: { type: String, default: '' },
})
const emit = defineEmits(['manual', 'update:mode', 'refresh', 'update:quality', 'update:exposure', 'update:timeMinute', 'time-play', 'time-live'])
const conditions = WEATHER_CONDITIONS
const exposureOptions = [
    { value: 'auto', label: '自动' },
    { value: 'bright', label: '明亮' },
    { value: 'original', label: '原始' },
]
const weatherLabel = computed(() => conditions.find((item) => item.value === props.weather.condition)?.label || '天气未知')
const settings = ref(null)
const toggle = ref(null)
const loading = computed(() => props.status === 'loading' || props.status.includes('更新中'))
const timeState = computed(() => props.timeMode === 'live' ? '跟随当前' : props.timePlaying ? '加速播放中' : '手动时间')
const weatherState = computed(() => props.weather.status === 'fresh' ? '最近天气' : props.weather.status === 'stale' ? '已过期' : '待更新')
const fallbackStatus = computed(() => props.weather.status === 'stale' ? '天气已过期 · 保留上次环境' : props.mode === 'live' ? '等待天气更新' : '手动演示 · 未请求外部天气')
const observedTime = computed(() => {
    const time = new Date(props.weather.observedAt)
    return Number.isFinite(time.getTime()) ? time.toISOString().replace('T', ' ').replace('.000Z', ' UTC') : '无效观测时间'
})
function updateMinute(event) {
    const value = Number(event.target.value)
    if (Number.isFinite(value)) emit('update:timeMinute', Math.max(0, Math.min(1439, Math.round(value))))
}
function collapse() {
    if (settings.value) settings.value.open = false
    toggle.value?.focus()
}
</script>

<style scoped>
.rt-environment { position: absolute; right: max(20px, env(safe-area-inset-right)); bottom: var(--rt-environment-bottom, 168px); z-index: 4; width: 264px; max-width: calc(100% - 40px); color: #e5eeed; font: 12px/1.5 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif; }
.rt-environment *, .rt-environment *::before, .rt-environment *::after { box-sizing: border-box; }
.rt-environment-settings { position: relative; }
.rt-environment-toggle { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 10px 12px; list-style: none; cursor: pointer; border: 1px solid rgba(179,206,207,.25); border-radius: 9px; background: rgba(15,30,43,.96); }
.rt-environment-toggle::-webkit-details-marker { display: none; }
.rt-environment-toggle > span:first-child { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.rt-environment-toggle > span:last-child { color: #b5ddcf; font-size: 11px; }
.rt-environment-toggle small, .rt-environment legend small { color: #a3b6bb; font-size: 10px; }
.rt-environment-drawer { position: absolute; right: calc(100% + 12px); bottom: 0; width: 320px; max-height: max(180px, calc(100svh - 290px)); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 14px; border: 1px solid rgba(179,206,207,.25); border-radius: 12px; background: rgba(15,30,43,.98); box-shadow: 0 8px 24px rgba(5,15,23,.25); }
.rt-environment-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
.rt-environment h2 { margin: 0; font-size: 14px; }
.rt-environment button, .rt-environment select { min-height: 36px; border: 1px solid rgba(179,206,207,.25); border-radius: 6px; background: #1b303e; color: #e5eeed; padding: 5px 9px; cursor: pointer; font: inherit; }
.rt-environment button:hover:enabled { border-color: #83bfae; }
.rt-environment button[aria-pressed='true'] { color: #b5ddcf; border-color: #83bfae; background: #28483f; }
.rt-environment button:disabled { opacity: .48; cursor: not-allowed; }
.rt-environment button:focus-visible, .rt-environment select:focus-visible, .rt-environment summary:focus-visible, .rt-environment input:focus-visible { outline: 2px solid #83bfae; outline-offset: 3px; }
.rt-environment-modes, .rt-environment-conditions, .rt-daylight-actions { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 6px; }
.rt-environment-conditions { grid-template-columns: repeat(4,minmax(0,1fr)); margin-top: 8px; }
.rt-environment fieldset { min-width: 0; margin: 12px 0 0; padding: 0; border: 0; }
.rt-environment .rt-daylight-controls { margin-top: 0; }
.rt-environment legend { padding: 0; margin-bottom: 7px; color: #a3b6bb; }
.rt-environment legend small { margin-left: 6px; }
.rt-daylight-current { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.rt-daylight-current > span { color: #c5d5d7; }
.rt-daylight-current output { color: #b5ddcf; font-size: 24px; font-variant-numeric: tabular-nums; line-height: 1.3; }
.rt-environment .rt-daylight-location { margin-top: 3px; color: #a3b6bb; font-size: 11px; }
.rt-daylight-range-label { display: flex; justify-content: space-between; gap: 8px; margin-top: 10px; font-size: 11px; }
.rt-daylight-range-label small { font-size: 10px; }
.rt-daylight-controls input[type='range'] { display: block; width: 100%; min-height: 36px; margin: 0; accent-color: #83bfae; cursor: pointer; }
.rt-daylight-ticks { display: flex; justify-content: space-between; padding: 0 5px; color: #a3b6bb; font-size: 10px; font-variant-numeric: tabular-nums; }
.rt-daylight-actions { margin-top: 9px; }
.rt-environment .rt-weather-controls { padding-top: 4px; }
.rt-environment-quality { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 14px; }
.rt-environment select { min-width: 120px; }
.rt-environment-exposure { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; }
.rt-environment-segment { display: flex; gap: 5px; }
.rt-environment-segment button { min-height: 30px; padding: 3px 10px; font-size: 11px; }
.rt-environment-info { margin-top: 12px; border-top: 1px solid rgba(179,206,207,.16); padding-top: 6px; }
.rt-environment-info > summary { min-height: 36px; padding: 8px 0; color: #a3b6bb; cursor: pointer; font-size: 11px; }
.rt-environment-meta { display: grid; gap: 6px; margin: 5px 0 0; font-size: 10px; }
.rt-environment-meta > div { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.rt-environment-meta dt { flex: none; color: #a3b6bb; }
.rt-environment-meta dd { margin: 0; text-align: right; overflow-wrap: anywhere; }
.rt-environment p { margin: 9px 0 0; overflow-wrap: anywhere; }
.rt-environment-status { color: #b5ddcf; font-size: 11px; }
.rt-environment-error, .rt-environment-notice { color: #edbe95; font-size: 11px; }
.rt-environment-note { color: #a3b6bb; font-size: 10px; line-height: 1.7; }
.rt-environment-refresh { width: 100%; margin-top: 10px; }
/* 桌面向左展开，避开测点详情；窄屏和低矮横屏进入文档流，可随页面滚动。 */
@media (min-width: 1400px) and (min-height: 820px) { .rt-environment { bottom: var(--rt-environment-bottom, 180px); } }
@media (min-width: 701px) and (max-width: 960px) { .rt-environment { bottom: var(--rt-environment-bottom, 200px); width: 210px; } .rt-environment-drawer { width: 300px; } }
@media (max-width: 700px), (max-height: 640px) {
    .rt-environment { position: relative; inset: auto; flex: none; width: auto; max-width: none; margin: 10px; z-index: 2; }
    .rt-environment-drawer { position: relative; inset: auto; width: 100%; max-height: none; margin-top: 8px; }
    .rt-environment button, .rt-environment select, .rt-daylight-controls input[type='range'], .rt-environment-info > summary { min-height: 44px; }
}
</style>
