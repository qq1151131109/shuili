<template>
    <main class="rt-root" :class="{ 'rt-embedded': embedded, 'rt-platform': platformMode, 'rt-has-alarm': status.tone !== 'normal' }" data-testid="reservoir-root" :data-playing="playing" :data-preset="activePreset" :data-standalone="standalone">
        <div v-if="platformMode && platformError" class="rt-platform-badge" data-testid="platform-badge">
            <b>平台取数异常</b>
            <em>{{ platformError }}</em>
        </div>
        <div v-else-if="standalone && standaloneNotice" class="rt-platform-notice" data-testid="standalone-notice">
            <b>{{ standaloneNotice }}</b>
            <a :href="platformHome">打开平台</a>
        </div>
        <div ref="sceneElement" class="rt-canvas" data-testid="reservoir-scene" :data-quality="quality" :data-dpr="canvasState.dpr" role="region" aria-label="水库三维场景，可旋转缩放；也可使用监测列表定位测点" tabindex="-1">
            <TresCanvas v-bind="canvasState">
                <TresPerspectiveCamera :position="initialCameraPosition" :fov="46" :near="0.5" :far="4000" />
                <OrbitControls
                    :make-default="true"
                    :enable-damping="true"
                    :damping-factor="0.06"
                    :max-distance="1200"
                    :min-distance="selectedId === 'tailwater' ? 8 : 40"
                    :max-polar-angle="1.48"
                    :target="initialTarget"
                />
                <ReservoirWorld
                    :level="liveLevel"
                    :tailwater="hydro.tailwater"
                    :gate="scenario.gate"
                    :stations="allStations"
                    :selected-id="selectedId"
                    :focus="focus"
                    :cruise="cruise"
                    :reset-nonce="resetNonce"
                    :quality="quality"
                    :weather="sceneWeather"
                    :daylight="daylight"
                    :levels="platformLevels"
                    :objects="objects"
                    :compact="embedded"
                    @select="selectStation"
                    @select-object="selectObject"
                />
            </TresCanvas>
            <HydroGaugeOverlay
                :visible="['level', 'tailwater'].includes(selectedId)"
                :label="selectedId === 'tailwater' ? '下游水尺' : '上游水尺'"
                :source-note="selectedId === 'tailwater' ? '简化泄量—尾水响应 · 示意非实测' : '示意非实测'"
                :level="gaugeReadout.level" :start-level="gaugeReadout.startLevel" :peak-level="gaugeReadout.peakLevel"
                :trend="gaugeReadout.trend" :phase-label="hydro.phaseLabel" :playing="playing"
                @view-gate="selectStation('gate')"
            />
        </div>
        <HudHeader
            :clock="headerClock"
            :level="liveLevel"
            :status="status"
            :cruise="cruise"
            :quality="quality"
            :dpr="canvasState.dpr"
            :mode="platformMode ? 'platform' : 'demo'"
            :site-name="platformSite?.name || '青山水库'"
            :home-href="standalone ? platformHome : ''"
            :screen-mode="screenMode"
            :weather-label="weatherLabel"
            :daylight-label="daylight.phaseLabel || ''"
            @view-gauge="selectStation('level')"
            @view-tailwater="selectStation('tailwater')"
            @toggle-cruise="toggleCruise"
            @reset-view="resetView"
            @exit-screen="requestExit"
        />
        <AlarmBanner :level="liveLevel" :limit="platformMode ? (platformSite?.flood_limit_level ?? null) : RESERVOIR.floodLimit" :tone="status.tone" :has-detail="!!selectedStation" :mode="platformMode ? 'platform' : 'demo'" />
        <StationList :stations="allStations" :selected-id="selectedId" :playing="playing" :mode="platformMode ? 'platform' : 'demo'" :updated-at="platformUpdatedAt" @select="selectStation" />
        <div class="rt-right-panels" aria-label="测点详情与视频接入">
        <StationDetail
            v-if="selectedStation"
            :station="selectedStation"
            :history="history[selectedStation.id] || []"
            :limits="STATION_LIMITS[selectedStation.id]"
            :updated-at="updatedAt"
            :mode="platformMode ? 'platform' : 'demo'"
            @view-scene="showScene"
            @close="clearSelection"
        />
        <ObjectCard v-if="selectedObject" :object="selectedObject" @close="selectedObjectKey = ''" />
        <AlarmList v-if="platformMode" :alarms="platformAlarms" @select="selectStation" />
        <CameraPanel :cameras="SITE_CONFIG.cameras ?? []" />
        </div>
        <div v-if="platformMode" class="rt-bottom-stack">
            <WaterLevelPanel
                :frames="timeline.frames"
                :index="timeline.index"
                :now-index="timeline.nowIndex"
                :playing="timeline.playing"
                :speed="timeline.speed"
                :level="liveLevel"
                :levels="platformLevels"
                :derived="platformDerived"
                :span-label="timeline.spanLabel"
                :active="timeline.active"
                :has-forecast="timeline.hasForecast"
                :forecast="timeline.forecast"
                :compact="embedded"
                @seek="timelineSeek"
                @toggle="toggleTimeline"
                @live="timelineLive"
                @update:speed="timeline.speed = $event"
            />
        </div>
        <ScenarioPanel
            v-if="!platformMode"
            :scenario="scenario"
            :readouts="readouts"
            :dirty="dirty"
            :playing="playing"
            :elapsed="elapsed"
            :active-preset="activePreset"
            :notice="notice"
            :demo="hydro"
            @update="updateScenario"
            @preset="applyPreset"
            @toggle-play="togglePlay"
            @reset="resetScenario"
        />
        <EnvironmentPanel
            :weather="sceneWeather" :mode="hydroWeather ? 'manual' : weatherMode" :status="hydroWeather ? '水文情景正在控制降雨特效；手动选择天气可独立覆盖特效。' : weatherStatus" :error="hydroWeather ? '' : weatherError"
            :can-follow="canFollow" :quality="quality" :exposure="viewExposure"
            :time-mode="timeMode" :time-playing="timePlaying" :time-minute="timeMinute"
            :date-label="dateLabel" :time-label="timeLabel" :location-label="locationLabel"
            @update:time-minute="setMinute" @time-play="setPlaying(!timePlaying)" @time-live="setLive"
            @update:exposure="viewExposure = $event"
            @manual="overrideWeather" @update:mode="overrideWeatherMode" @refresh="refreshWeather"
            @update:quality="quality = $event"
        />
        <footer class="rt-footnote">{{ platformMode ? '数据来源：平台 API · 三维场景为示意 · 未接入点位标注“示意” · 不用于调度决策' : standalone ? '未连接平台 · 场景与监测为演示数据 · 不用于调度决策' : '程序化场景 · 监测为模拟数据 · 天气来源见环境面板 · 不用于调度决策' }}</footer>
        <div class="rt-hint">拖动旋转 / 滚轮缩放 / 选择测点定位</div>
    </main>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ACESFilmicToneMapping, PCFSoftShadowMap, SRGBColorSpace } from 'three'
import { TresCanvas } from '@tresjs/core'
import { OrbitControls } from '@tresjs/cientos'
import ReservoirWorld from '../components/world/ReservoirWorld.vue'
import HudHeader from '../components/hud/HudHeader.vue'
import StationList from '../components/hud/StationList.vue'
import StationDetail from '../components/hud/StationDetail.vue'
import ScenarioPanel from '../components/hud/ScenarioPanel.vue'
import HydroGaugeOverlay from '../components/hud/HydroGaugeOverlay.vue'
import { createHydroState, startHydroDemo, stepHydroDemo } from '../common/hydroDemo'
import AlarmBanner from '../components/hud/AlarmBanner.vue'
import AlarmList from '../components/hud/AlarmList.vue'
import WaterLevelPanel from '../components/hud/WaterLevelPanel.vue'
import ObjectCard from '../components/hud/ObjectCard.vue'
import CameraPanel from '../components/hud/CameraPanel.vue'
import EnvironmentPanel from '../components/hud/EnvironmentPanel.vue'
import { useWeather } from '../common/useWeather'
import { useDaylight } from '../common/useDaylight'
import { SITE_CONFIG } from '../data/site'
import { resolveQuality } from '../common/quality'
import { STATION_LIMITS } from '../data/stations'
import { RESERVOIR, SCENARIO_DEFAULTS, advanceWaterBalance, advanceTailwater, tailwaterTarget, buildStationReadings, levelStatus, totalDischarge, volumeWan } from '../data/simulation'
import { configurePlatform, isPlatformReady, latestGate, latestLevel, latestRain, latestTailwater, levelToneFromSnapshot, loadTwinContext, mergeSnapshot } from '../common/platformAdapter'
import { bootstrapStandalonePlatform, isTwinAppStandalone, platformHomeUrl, renewStandalonePlatform, RENEW_MS } from '../common/platformSession'
import { weatherConditionLabel } from '../data/weather.js'
import { buildTimeline, formatFrameTime, frameSpanLabel, parseTs, toneForLevel, trendOf } from '../common/timeline'
import { projectObjects } from '../common/geo.js'
import { layoutExtraStations } from '../common/stationLayout.js'

const initialTarget = [-48, 22, -145]
// 相机落点必须绑定稳定引用：模板里写数组字面量时，每次重渲染（时钟 250ms 一次、
// 平台取数 10s 一次）都会产生一个新数组，三维渲染器把它当成新位置重新写进相机，
// 与镜头飞行动画抢控制权，表现为点水尺/巡航后镜头被拉回远景。initialTarget 同理。
const initialCameraPosition = [350, 245, 445]
const { weather, mode: weatherMode, statusText: weatherStatus, error: weatherError, canFollow,
    refresh: refreshWeather, setManual, setMode: setWeatherMode } = useWeather(SITE_CONFIG)
const { daylight, timeMode, playing: timePlaying, minute: timeMinute, dateLabel, timeLabel, locationLabel,
    setMinute, setPlaying, setLive, setTimestamp } = useDaylight(SITE_CONFIG)
const quality = ref('auto')
const sceneElement = ref(null)
const initialQuality = resolveQuality({ deviceDpr: typeof window === 'undefined' ? 1 : window.devicePixelRatio })
const canvasState = reactive({
    clearColor: '#102330',
    shadows: true,
    alpha: false,
    antialias: true,
    dpr: initialQuality.dpr,
    outputColorSpace: SRGBColorSpace,
    toneMapping: ACESFilmicToneMapping,
    toneMappingExposure: 0.98,
    shadowMapType: PCFSoftShadowMap,
})

const viewExposure = ref('auto')
// 只调渲染曝光，不改太阳、天气、相机、现场读数或回放时间。
watch(() => [viewExposure.value, daylight.value?.daylightFactor], ([mode, day]) => {
    const daylightFactor = Number.isFinite(day) ? Math.max(0, Math.min(1, day)) : 1
    canvasState.toneMappingExposure = mode === 'original' ? 0.98 : mode === 'bright' ? 1.7 : 0.98 + (1 - daylightFactor) * 0.52
}, { immediate: true })

const BASE_RAIN = 0
const scenario = reactive({ ...SCENARIO_DEFAULTS })
const hydro = ref(createHydroState({ ...SCENARIO_DEFAULTS, level: SCENARIO_DEFAULTS.levelTarget, rain: BASE_RAIN }))
const accumulatedRain = ref(0)
const hydroWeather = ref(false)
const sceneWeather = computed(() => hydroWeather.value
    ? { ...weather.value, condition: rain.value > 0.1 ? 'rain' : 'cloudy', cloudCover: rain.value > 0.1 ? 100 : 75,
        intensity: Math.min(1, rain.value / 80), source: 'manual', label: '水文情景天气（模拟）' }
    : weather.value)
function overrideWeather(patch) {
    hydroWeather.value = false
    setManual(patch)
}
function overrideWeatherMode(mode) {
    hydroWeather.value = false
    setWeatherMode(mode)
}
const liveLevel = ref(scenario.levelTarget)
const rain = ref(BASE_RAIN)
const stations = ref([])
// 平台里没有固定锚点的测站：按类型示意布点，站码与读数是平台真实值。
const extraStations = ref([])
const allStations = computed(() => extraStations.value.length
    ? [...stations.value, ...extraStations.value]
    : stations.value)
const history = reactive({})
const playing = ref(false)
const elapsed = ref(0)
const activePreset = ref('idle')
const notice = ref('上下游水尺演示 · 选择降雨涨水、开闸退水或完整演示')
const selectedId = ref('')
const focus = reactive({ id: '', nonce: 0 })
const cruise = ref(false)
const resetNonce = ref(0)
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const clock = ref(timeFormatter.format(new Date()))
const updatedAt = ref(clock.value)
const platformMode = ref(false)
const platformSite = ref(null)
const platformUpdatedAt = ref('')
const platformError = ref('')
const platformTone = ref('normal')
const platformHome = platformHomeUrl()
const standalone = ref(false)
// 平台大屏：父窗口加载时带 ?screen=1。仅这一种情况需要自带的"返回后台"。
const screenMode = ref(false)
const weatherLabel = computed(() => weatherConditionLabel(sceneWeather.value?.condition))
const embedded = ref(false)
const standaloneNotice = ref('')
const pendingFocus = ref('')
let platformOrigin = ''
let sessionAccessToken = ''
let sessionSiteId = 0
let sessionRenewal = null
let sessionRetry = null
const platformContext = ref(null)
const platformLevels = ref(null)
const platformDerived = ref(null)
const objects = ref([])
const selectedObjectKey = ref('')
const selectedObject = computed(() => objects.value.find((item) => `${item.kind}-${item.id}` === selectedObjectKey.value) || null)
const timeline = reactive({
    active: false,
    playing: false,
    index: 0,
    nowIndex: 0,
    speed: 2,
    frames: [],
    spanLabel: '',
    from: '',
    to: '',
    hasForecast: false,
    forecast: null,
})
const timelineStats = computed(() => {
    const levels = timeline.frames.map((frame) => frame.level).filter((value) => Number.isFinite(value))
    const tails = timeline.frames.map((frame) => frame.tailwater).filter((value) => Number.isFinite(value))
    return {
        startLevel: levels.length ? levels[0] : null,
        peakLevel: levels.length ? Math.max(...levels) : null,
        startTailwater: tails.length ? tails[0] : null,
        peakTailwater: tails.length ? Math.max(...tails) : null,
    }
})
const timelineTrend = computed(() => trendOf(timeline.frames, timeline.index))
const headerClock = computed(() => {
    if (!platformMode.value || !timeline.active) return clock.value
    const frame = timeline.frames[timeline.index]
    return frame ? formatFrameTime(frame.ts) : clock.value
})
let timelineClock = 0
let platformTimer = null
const statusMap = {
    normal: { label: '情景平稳', tone: 'normal' },
    warn: { label: '情景告警 · 超汛限', tone: 'warn' },
    danger: { label: '情景告警 · 高水位', tone: 'danger' },
}
const platformStatusMap = {
    normal: { label: '平台监测 · 正常', tone: 'normal' },
    warn: { label: '平台预警 · 关注', tone: 'warn' },
    danger: { label: '平台预警 · 严重', tone: 'danger' },
}
const status = computed(() => platformMode.value
    ? (platformStatusMap[platformTone.value] || platformStatusMap.normal)
    : statusMap[levelStatus(liveLevel.value)])
const dirty = computed(() =>
    liveLevel.value !== SCENARIO_DEFAULTS.levelTarget || scenario.gate !== SCENARIO_DEFAULTS.gate ||
    scenario.inflow !== SCENARIO_DEFAULTS.inflow || rain.value !== BASE_RAIN || elapsed.value > 0,
)
const selectedStation = computed(() => allStations.value.find((item) => item.id === selectedId.value) || null)
const floodLimit = computed(() => platformSite.value?.flood_limit_level ?? null)
const platformAlarms = computed(() => {
    const alarms = platformContext.value?.alarms || []
    return alarms
        .map((alarm) => {
            const station = allStations.value.find((item) => item.platform && Number(item.platform.id) === Number(alarm.station_id))
            return { ...alarm, stationId: station?.id || '', stationName: station?.name || '' }
        })
        .filter((alarm) => alarm.stationId)
})
const readouts = computed(() => ({
    level: liveLevel.value,
    volume: volumeWan(liveLevel.value),
    discharge: totalDischarge(liveLevel.value, scenario.gate),
    netFlow: scenario.inflow - totalDischarge(liveLevel.value, scenario.gate),
    rain: rain.value,
    accumulatedRain: accumulatedRain.value,
    levelChange: liveLevel.value - hydro.value.startLevel,
    trend: !playing.value ? 'steady' : Math.abs(scenario.inflow - totalDischarge(liveLevel.value, scenario.gate)) < 1 ? 'steady'
        : scenario.inflow > totalDischarge(liveLevel.value, scenario.gate) ? 'rising' : 'falling',
}))
const gaugeReadout = computed(() => {
    if (timeline.active) {
        return selectedId.value === 'tailwater'
            ? { level: hydro.value.tailwater, startLevel: timelineStats.value.startTailwater, peakLevel: timelineStats.value.peakTailwater, trend: timelineTrend.value }
            : { level: liveLevel.value, startLevel: timelineStats.value.startLevel, peakLevel: timelineStats.value.peakLevel, trend: timelineTrend.value }
    }
    if (selectedId.value !== 'tailwater') return {
        level: liveLevel.value, startLevel: hydro.value.startLevel, peakLevel: hydro.value.peakLevel, trend: readouts.value.trend,
    }
    const delta = tailwaterTarget(readouts.value.discharge) - hydro.value.tailwater
    return {
        level: hydro.value.tailwater, startLevel: hydro.value.startTailwater, peakLevel: hydro.value.peakTailwater,
        trend: !playing.value || Math.abs(delta) < 0.001 ? 'steady' : delta > 0 ? 'rising' : 'falling',
    }
})

let lastHistoryMinute = -1
function refreshReadings(resetHistory = false) {
    if (platformMode.value) return
    extraStations.value = []
    stations.value = buildStationReadings({ level: liveLevel.value, tailwater: hydro.value.tailwater, rain: rain.value, gate: scenario.gate, noise: false })
    const sampleHistory = resetHistory || Math.floor(elapsed.value / 300) !== lastHistoryMinute || !playing.value
    if (sampleHistory) lastHistoryMinute = Math.floor(elapsed.value / 300)
    for (const station of stations.value) {
        const value = Number(station.text)
        if (resetHistory || !history[station.id]) history[station.id] = [value]
        else if (sampleHistory) {
            history[station.id].push(value)
            if (history[station.id].length > 120) history[station.id].shift()
        }
    }
    updatedAt.value = timeFormatter.format(new Date())
}
refreshReadings(true)

const FRAME_STATION_MAP = {
    level: 'level',
    tailwater: 'tailwater',
    rain: 'rain',
    gate: 'gate',
    seep: 'seep',
    disp: 'disp',
}

function syncStationReadings(frame) {
    for (const [key, stationId] of Object.entries(FRAME_STATION_MAP)) {
        const value = frame[key]
        if (!Number.isFinite(value)) continue
        const station = stations.value.find((item) => item.id === stationId)
        if (!station) continue
        station.value = value
        station.text = value.toFixed(station.decimals ?? 2)
        station.updatedAt = frame.ts
        if (stationId === 'level') station.tone = platformTone.value
    }
}

// 时间轴帧驱动场景：水位、尾水、雨强、闸门开度、渗压、位移、光照和测点读数一起走。
function applyTimelineFrame(index, { syncSun = true } = {}) {
    const frame = timeline.frames[index]
    if (!frame) return
    timeline.index = index
    if (Number.isFinite(frame.level)) liveLevel.value = frame.level
    hydro.value = {
        ...hydro.value,
        level: liveLevel.value,
        tailwater: Number.isFinite(frame.tailwater) ? frame.tailwater : hydro.value.tailwater,
        startLevel: timelineStats.value.startLevel ?? liveLevel.value,
        peakLevel: timelineStats.value.peakLevel ?? liveLevel.value,
        startTailwater: timelineStats.value.startTailwater ?? hydro.value.tailwater,
        peakTailwater: timelineStats.value.peakTailwater ?? hydro.value.tailwater,
    }
    if (Number.isFinite(frame.rain)) rain.value = frame.rain
    if (Number.isFinite(frame.gate)) scenario.gate = frame.gate
    platformTone.value = toneForLevel(liveLevel.value, floodLimit.value)
    platformUpdatedAt.value = formatFrameTime(frame.ts)
    updatedAt.value = platformUpdatedAt.value
    syncStationReadings(frame)
    if (syncSun) syncSceneTime(frame.ts)
    notice.value = frame.source === 'forecast'
        ? `预报帧 · ${platformUpdatedAt.value}（非专业洪水预报，不得作为调度依据）`
        : timeline.active ? `历史帧 · ${platformUpdatedAt.value}` : `平台实时数据 · ${platformSite.value?.name || ''}`
}

function syncSceneTime(ts) {
    const epoch = parseTs(ts)
    if (!Number.isFinite(epoch)) return
    try { setTimestamp(epoch) } catch { /* 时间不可解析时保留当前光照 */ }
}

function timelineSeek(index) {
    if (!timeline.frames.length) return
    timeline.active = true
    timeline.playing = false
    timelineClock = 0
    applyTimelineFrame(Math.max(0, Math.min(timeline.frames.length - 1, index)))
}

function toggleTimeline() {
    if (!timeline.frames.length) return
    if (!timeline.active) {
        timeline.active = true
        timelineClock = 0
        applyTimelineFrame(0)
    }
    timeline.playing = !timeline.playing
    if (timeline.playing && timeline.index >= timeline.frames.length - 1) applyTimelineFrame(0)
    notice.value = timeline.playing ? '时间轴播放中 · 拖动可定位时刻' : '时间轴已暂停 · 场景保持在当前帧'
}

function timelineLive() {
    timeline.active = false
    timeline.playing = false
    timelineClock = 0
    setLive()
    if (platformContext.value) applyTwinContext(platformContext.value)
    notice.value = `平台实时数据 · ${platformSite.value?.name || ''}`
}

function advanceTimeline() {
    if (!timeline.playing) return
    const next = timeline.index + 1
    if (next >= timeline.frames.length) {
        timeline.playing = false
        notice.value = '时间轴已到最后一帧，可回到实时或重新播放'
        return
    }
    applyTimelineFrame(next)
}

function applyTwinContext(context) {
    platformContext.value = context
    platformSite.value = context.site || null
    platformLevels.value = context.site || null
    platformDerived.value = context.derived || null
    const demo = buildStationReadings({ level: liveLevel.value, tailwater: hydro.value.tailwater, rain: rain.value, gate: scenario.gate, noise: false })
    const merged = mergeSnapshot(context, demo)
    stations.value = merged.stations
    extraStations.value = layoutExtraStations(merged.extraStations)
    for (const [id, values] of Object.entries(merged.series)) {
        if (values.length) history[id] = values.slice(-120)
    }
    for (const station of extraStations.value) {
        if (station.history?.length) history[station.id] = station.history.slice(-120)
    }
    objects.value = projectObjects(context.objects, SITE_CONFIG.geoAnchor)
    const built = buildTimeline(context)
    timeline.frames = built.frames
    timeline.nowIndex = built.nowIndex
    timeline.from = built.from
    timeline.to = built.to
    timeline.hasForecast = built.hasForecast
    timeline.forecast = built.forecast
    timeline.spanLabel = frameSpanLabel(built.frames, built.nowIndex)
    timeline.index = Math.max(0, Math.min(timeline.index, Math.max(0, built.frames.length - 1)))
    drainPendingFocus()
    platformError.value = ''
    if (timeline.active) {
        applyTimelineFrame(timeline.index)
        notifyPlatformState()
        return
    }
    const level = latestLevel(context)
    if (level !== null) {
        liveLevel.value = level
        hydro.value = { ...hydro.value, level, peakLevel: Math.max(hydro.value.peakLevel, level) }
    }
    const tail = latestTailwater(context)
    if (tail !== null) hydro.value = { ...hydro.value, tailwater: tail }
    const rainValue = latestRain(context)
    if (rainValue !== null) rain.value = rainValue
    const gateValue = latestGate(context)
    if (gateValue !== null) scenario.gate = gateValue
    platformTone.value = levelToneFromSnapshot(context)
    platformUpdatedAt.value = context.generated_at ? timeFormatter.format(new Date(context.generated_at)) : ''
    updatedAt.value = platformUpdatedAt.value || timeFormatter.format(new Date())
    timeline.index = built.nowIndex
    notice.value = `平台实时数据 · ${platformSite.value?.name || ''}`
    notifyPlatformState()
}

let platformRefreshing = false
async function refreshPlatform() {
    if (!isPlatformReady() || platformRefreshing) return
    platformRefreshing = true
    try {
        const context = await loadTwinContext({ hours: 48, points: 240 })
        applyTwinContext(context)
    } catch (err) {
        platformError.value = err.message || '平台取数失败'
        notice.value = `平台取数失败：${platformError.value}`
        notifyPlatformState()
    } finally {
        platformRefreshing = false
    }
}

let configuredSiteId = 0
function startPlatformAuth(payload) {
    if (!configurePlatform(payload)) return
    const nextSiteId = Number(payload.siteId)
    const sameSite = platformMode.value && configuredSiteId === nextSiteId
    configuredSiteId = nextSiteId
    if (sameSite) {
        platformError.value = ''
        void refreshPlatform()
        return
    }
    platformMode.value = true
    playing.value = false
    cruise.value = false
    timeline.active = false
    timeline.playing = false
    timeline.frames = []
    timeline.index = 0
    timelineClock = 0
    platformContext.value = null
    platformError.value = ''
    clearSelection()
    selectedObjectKey.value = ''
    notifyPlatformState()
    void refreshPlatform()
    if (platformTimer) clearInterval(platformTimer)
    platformTimer = setInterval(refreshPlatform, 10000)
}

function focusPlatformStation(value) {
    const id = String(value || '')
    if (!id) return
    pendingFocus.value = id
    if (allStations.value.some((station) => station.id === id)) {
        pendingFocus.value = ''
        selectStation(id)
    }
}

function drainPendingFocus() {
    const id = pendingFocus.value
    if (!id) return
    pendingFocus.value = ''
    if (allStations.value.some((station) => station.id === id)) selectStation(id)
}

function notifyPlatformState() {
    if (typeof window === 'undefined' || window.parent === window) return
    window.parent.postMessage({
        type: 'ros:twin-state',
        mode: platformMode.value ? 'platform' : 'demo',
        siteId: platformSite.value?.id ?? (configuredSiteId || null),
        siteName: platformSite.value?.name || '',
        selected: selectedId.value,
        updatedAt: platformUpdatedAt.value,
        cruise: cruise.value,
        error: platformError.value,
    }, platformOrigin || '*')
}

function onPlatformMessage(event) {
    if (typeof window === 'undefined' || window.parent === window) return
    if (event.source !== window.parent) return
    if (!event.data || typeof event.data !== 'object') return
    if (platformOrigin && event.origin !== platformOrigin) return
    if (!platformOrigin && event.origin) platformOrigin = event.origin
    if (event.data.type === 'ros:focus') {
        focusPlatformStation(event.data.stationId)
        return
    }
    if (event.data.type === 'ros:view') {
        const view = String(event.data.view || '')
        if (view === 'level' || view === 'tailwater') focusPlatformStation(view)
        else if (view === 'cruise') toggleCruise()
        else if (view === 'reset' || view === 'overview') resetView()
        notifyPlatformState()
        return
    }
    if (event.data.type !== 'ros:auth') return
    startPlatformAuth({
        baseUrl: event.data.platformUrl || event.data.baseUrl,
        token: event.data.token,
        siteId: event.data.siteId,
    })
}

// "返回后台"和 Esc 都走同一条出口：告诉父窗口离开大屏。
function requestExit() {
    if (typeof window === 'undefined' || window.parent === window) return
    window.parent.postMessage({ type: 'ros:exit-screen' }, platformOrigin || '*')
}

// 三维画布拿到焦点后，Esc 只会落到 iframe 里；转发给父窗口，大屏才能用 Esc 退出。
function onGlobalKeydown(event) {
    if (event.key !== 'Escape') return
    requestExit()
}

function notifyPlatformReady() {
    if (typeof window === 'undefined' || window.parent === window) return
    window.parent.postMessage({ type: 'ros:twin-ready' }, '*')
}

async function connectStandalone() {
    standalone.value = true
    standaloneNotice.value = '正在连接平台会话…'
    try {
        const result = await bootstrapStandalonePlatform()
        if (!result.ok) {
            standaloneNotice.value = result.reason === 'unauthenticated'
                ? '未登录平台：当前显示演示数据'
                : result.reason === 'no_site'
                    ? '当前账号没有可访问的水库：当前显示演示数据'
                    : `平台连接失败：${result.message || '请稍后重试'}`
            return
        }
        sessionAccessToken = result.accessToken
        sessionSiteId = result.siteId
        standaloneNotice.value = ''
        startPlatformAuth(result)
        scheduleSessionRenewal()
    } catch {
        standaloneNotice.value = '平台连接失败：无法访问平台接口，当前显示演示数据'
    }
}

function scheduleSessionRenewal(delay = RENEW_MS) {
    clearTimeout(sessionRenewal)
    clearTimeout(sessionRetry)
    sessionRenewal = setTimeout(async () => {
        try {
            const result = await renewStandalonePlatform(sessionAccessToken, sessionSiteId)
            if (result.ok) {
                sessionAccessToken = result.accessToken
                configurePlatform(result)
                platformError.value = ''
                standaloneNotice.value = ''
                scheduleSessionRenewal()
                return
            }
            if (result.reason === 'unauthenticated') {
                standaloneNotice.value = '平台会话已过期：当前保持最后一次数据，请重新登录平台'
                return
            }
            platformError.value = '三维授权续期失败，正在重试'
            notifyPlatformState()
            sessionRetry = setTimeout(() => scheduleSessionRenewal(0), 15000)
        } catch {
            platformError.value = '三维授权续期失败，正在重试'
            notifyPlatformState()
            sessionRetry = setTimeout(() => scheduleSessionRenewal(0), 15000)
        }
    }, delay)
}

function stopSessionRenewal() {
    clearTimeout(sessionRenewal)
    clearTimeout(sessionRetry)
    sessionRenewal = null
    sessionRetry = null
}

function onVisibilityChange() {
    if (document.visibilityState === 'visible' && platformMode.value) void refreshPlatform()
}

function syncHydro(state) {
    hydro.value = state
    liveLevel.value = state.level
    scenario.gate = state.gate
    scenario.inflow = state.inflow
    rain.value = state.rain
    accumulatedRain.value = state.accumulatedRain
    elapsed.value = state.elapsed
    playing.value = state.playing
    notice.value = state.notice
}
function snapshotHydro() {
    return { ...hydro.value, level: liveLevel.value, gate: scenario.gate, inflow: scenario.inflow,
        rain: rain.value, accumulatedRain: accumulatedRain.value, elapsed: elapsed.value, playing: playing.value }
}
function tick(realSeconds) {
    if (platformMode.value && timeline.active && timeline.playing) {
        timelineClock += realSeconds * timeline.speed
        while (timelineClock >= 0.25 && timeline.playing) {
            timelineClock -= 0.25
            advanceTimeline()
        }
    }
    let remaining = realSeconds
    while (playing.value && remaining > 1e-8) {
        const step = Math.min(1, remaining)
        advanceTick(step)
        remaining -= step
    }
}
function advanceTick(realSeconds) {
    if (platformMode.value || !playing.value) return
    if (['rain', 'release', 'full'].includes(hydro.value.mode)) {
        syncHydro(stepHydroDemo(snapshotHydro(), realSeconds))
    } else {
        const seconds = realSeconds * 300
        const result = advanceWaterBalance({ level: liveLevel.value, gate: scenario.gate, inflow: scenario.inflow }, seconds)
        const tailwater = advanceTailwater(hydro.value.tailwater, totalDischarge((liveLevel.value + result.level) / 2, scenario.gate), seconds)
        liveLevel.value = result.level
        elapsed.value += seconds
        accumulatedRain.value += rain.value * seconds / 3600
        hydro.value = { ...snapshotHydro(), realElapsed: hydro.value.realElapsed + realSeconds,
            peakLevel: Math.max(hydro.value.peakLevel, liveLevel.value),
            tailwater, peakTailwater: Math.max(hydro.value.peakTailwater, tailwater), rate: 300 }
        if (result.bounded) {
            playing.value = false
            hydro.value = { ...hydro.value, playing: false, completed: true, phaseLabel: '边界停止' }
            notice.value = '已到演示水位边界，计算暂停'
        }
    }
    refreshReadings()
}

function selectStation(id) {
    if (!allStations.value.some((station) => station.id === id)) return
    selectedId.value = id
    selectedObjectKey.value = ''
    focus.id = id
    focus.nonce += 1
    cruise.value = false
    showScene()
    if (platformMode.value) notifyPlatformState()
}
function selectObject(key) {
    if (!key) return
    selectedObjectKey.value = selectedObjectKey.value === key ? '' : key
    selectedId.value = ''
}
function showScene() {
    if (typeof window === 'undefined' || !window.matchMedia('(max-width: 700px), (max-height: 640px)').matches) return
    sceneElement.value?.scrollIntoView({ block: 'start', behavior: 'auto' })
}
function clearSelection() {
    selectedId.value = ''
    selectedObjectKey.value = ''
    focus.id = ''
}
function updateScenario(key, value) {
    if (platformMode.value) { notice.value = '平台实时模式，情景推演已停用'; return }
    const ranges = { levelTarget: [168, 190], gate: [0, 100], inflow: [0, 800] }
    if (!ranges[key] || !Number.isFinite(value)) return
    playing.value = false
    lastHydroAt = performance.now()
    scenario[key] = Math.max(ranges[key][0], Math.min(ranges[key][1], value))
    activePreset.value = 'custom'
    hydro.value = { ...snapshotHydro(), mode: 'custom', phaseLabel: '手动推演', completed: false, progress: 0, rate: 300 }
    if (key === 'levelTarget') {
        liveLevel.value = scenario.levelTarget
        hydro.value = { ...hydro.value, level: liveLevel.value, startLevel: liveLevel.value, peakLevel: liveLevel.value,
            startTailwater: hydro.value.tailwater, peakTailwater: hydro.value.tailwater, elapsed: 0, realElapsed: 0 }
        elapsed.value = 0
        refreshReadings(true)
        notice.value = '已设定起始水位并重置过程线；播放后由来水量与下泄量联动'
    } else {
        refreshReadings()
        notice.value = playing.value ? '参数已生效，按新的净入库量继续演示计算' : '参数已设定；点击播放查看水位联动'
    }
}
function applyPreset(id) {
    if (platformMode.value) { notice.value = '平台实时模式，情景推演已停用'; return }
    if (!['rain', 'release', 'full'].includes(id)) return
    hydroWeather.value = true
    syncHydro(startHydroDemo(snapshotHydro(), id))
    activePreset.value = id
    lastHydroAt = performance.now()
    selectStation(selectedId.value === 'tailwater' ? 'tailwater' : 'level')
    refreshReadings()
}
function resetScenario() {
    if (platformMode.value) { notice.value = '平台实时模式，情景推演已停用'; return }
    playing.value = false
    hydroWeather.value = false
    Object.assign(scenario, SCENARIO_DEFAULTS)
    syncHydro(createHydroState({ level: SCENARIO_DEFAULTS.levelTarget, gate: SCENARIO_DEFAULTS.gate,
        inflow: SCENARIO_DEFAULTS.inflow, rain: BASE_RAIN }))
    activePreset.value = 'idle'
    lastHydroAt = performance.now()
    notice.value = '已恢复起点 · 上游184.20m、下游167.31m，累计雨量和历史归零'
    refreshReadings(true)
    selectStation(selectedId.value === 'tailwater' ? 'tailwater' : 'level')
}
function togglePlay() {
    if (platformMode.value) { notice.value = '平台实时模式，情景推演已停用'; return }
    if (hydro.value.completed) return
    playing.value = !playing.value
    hydro.value = { ...hydro.value, playing: playing.value }
    lastHydroAt = performance.now()
    notice.value = playing.value ? '情景继续 · 每秒推进5分钟，水位按水量平衡计算' : '情景已暂停 · 雨量、水位与过程保持不变'
}
function toggleCruise() {
    cruise.value = !cruise.value
    if (cruise.value) clearSelection()
    showScene()
}
function resetView() {
    cruise.value = false
    clearSelection()
    resetNonce.value += 1
    showScene()
}
let timer = null
let lastHydroAt = 0
let qualityTimer = null
let sceneResizeObserver = null
function refreshQuality() {
    const rect = sceneElement.value?.getBoundingClientRect()
    canvasState.dpr = resolveQuality({ mode: quality.value, deviceDpr: window.devicePixelRatio, width: rect?.width, height: rect?.height }).dpr
}
function scheduleQualityRefresh() {
    clearTimeout(qualityTimer)
    qualityTimer = setTimeout(refreshQuality, 120)
}
watch(quality, scheduleQualityRefresh)
onMounted(() => {
    const params = new URLSearchParams(window.location.search)
    embedded.value = params.get('embed') === '1' && window.parent !== window
    screenMode.value = params.get('screen') === '1' && window.parent !== window
    refreshQuality()
    window.addEventListener('resize', scheduleQualityRefresh)
    window.addEventListener('orientationchange', scheduleQualityRefresh)
    if (typeof ResizeObserver !== 'undefined') {
        sceneResizeObserver = new ResizeObserver(scheduleQualityRefresh)
        sceneResizeObserver.observe(sceneElement.value)
    }
    lastHydroAt = performance.now()
    timer = setInterval(() => {
        const now = performance.now()
        const seconds = Math.max(0, (now - lastHydroAt) / 1000)
        lastHydroAt = now
        clock.value = timeFormatter.format(new Date())
        tick(seconds)
    }, 250)
    window.addEventListener('message', onPlatformMessage)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('keydown', onGlobalKeydown)
    notifyPlatformReady()
    if (isTwinAppStandalone()) void connectStandalone()
})
onBeforeUnmount(() => {
    if (timer) clearInterval(timer)
    if (platformTimer) clearInterval(platformTimer)
    stopSessionRenewal()
    window.removeEventListener('message', onPlatformMessage)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('keydown', onGlobalKeydown)
    clearTimeout(qualityTimer)
    sceneResizeObserver?.disconnect()
    window.removeEventListener('resize', scheduleQualityRefresh)
    window.removeEventListener('orientationchange', scheduleQualityRefresh)
})
</script>

<style src="../components/hud/reservoir.css"></style>
