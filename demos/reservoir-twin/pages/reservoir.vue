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
        <div ref="sceneElement" class="rt-canvas" :class="{ 'rt-canvas-real': sceneLayer === 'real' }" :data-layer="sceneLayer" data-testid="reservoir-scene" :data-quality="quality" :data-dpr="canvasState.dpr" role="region" aria-label="水库三维场景，可旋转缩放；也可使用监测列表定位测点" tabindex="-1">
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
                    ref="worldRef"
                    :level="liveLevel"
                    :tailwater="hydro.tailwater"
                    :gate="scenario.gate"
                    :gate-openings="gateOpenings"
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
                    :tools="tools"
                    :seepage="seepageStations"
                    :track="trackPoints"
                    :base-layer="baseLayerConfig"
                    :dem="SITE_CONFIG.dem"
                    :flood="floodProp"
                    :weir="weirData"
                    :video-fusion="{ enabled: tools.videoFusionOn, url: videoFusionUrl, corners: SITE_CONFIG.videoFusion?.corners ?? [] }"
                    :compact="embedded"
                    @select="selectStation"
                    @select-object="selectObject"
                    @measure="onMeasure"
                    @elevation="onElevation"
                    @base-layer="baseLayerStatus = $event"
                    @dem="demStatus = $event"
                />
            </TresCanvas>
            <!-- 实景模型图层：只换模型，HUD 头/测点列表/右侧面板/水位过程全部留在原位。 -->
            <iframe
                v-if="realMounted"
                ref="realFrameRef"
                class="rt-real-scene"
                :class="{ 'is-hidden': sceneLayer !== 'real' }"
                title="瑞士罗桑大坝真实公开数据三维场景"
                :src="realFrameSrc"
                allow="fullscreen"
            />
            <HydroGaugeOverlay
                :visible="sceneLayer === 'sim' && ['level', 'tailwater'].includes(selectedId)"
                :label="selectedId === 'tailwater' ? '下游水尺' : '上游水尺'"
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
            :sites="accessSites"
            :site-id="platformSite?.id ?? null"
            :assistant-available="!standalone"
            :narrating="narrating"
            :real-scene-available="realSceneAvailable"
            :scene-layer="sceneLayer"
            @view-gauge="selectStation('level')"
            @view-tailwater="selectStation('tailwater')"
            @toggle-cruise="toggleCruise"
            @toggle-narration="toggleNarration"
            @reset-view="resetView"
            @exit-screen="requestExit"
            @switch-site="switchSite"
            @switch-real-scene="toggleSceneLayer"
            @open-assistant="openAssistant"
        />
        <Compass />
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
            :reference="levelReference"
            :phreatic="phreaticPayload"
            :phreatic-sections="phreaticSections"
            :phreatic-section-id="phreaticSectionChoice"
            :gate="gatePayload"
            @select-section="phreaticSectionChoice = $event"
            :weir="weirPayload"
            @view-scene="showScene"
            @close="clearSelection"
        />
        <ObjectCard v-if="selectedObject" :object="selectedObject" @close="selectedObjectKey = ''" />
        <AlarmList v-if="platformMode" :alarms="platformAlarms" @select="selectStation" />
        <CameraPanel :cameras="cameras" :gauge-rows="gaugeRows" :channels="videoChannels" />
        <FusionPanel v-if="platformMode" :fusion="assimilation" />
        <DispatchPanel
            v-if="platformMode"
            :dispatch="dispatchInfo"
            :level="liveLevel"
            :gate="scenario.gate"
            :rehearsal="rehearsal"
            @rehearse="startRehearsal"
            @stop="stopRehearsal"
        />
        <FloodPanel
            v-if="platformMode"
            :state="floodState"
            @start="startFlood"
            @toggle="toggleFloodPlay"
            @stop="stopFlood"
            @time="seekFlood"
        />
        <SandboxPanel
            v-if="platformMode"
            :state="sandboxState"
            :level="liveLevel"
            :flood-limit="floodLimit"
            @start="startSandbox"
            @toggle="toggleSandbox"
            @stop="stopSandbox"
        />
        <ToolsPanel
            :tools="tools"
            :measure="measureResult"
            :elevation="elevationAt"
            :video-url="videoFusionUrl"
            :video-calibrated="videoCalibrated"
            :video-simulated="videoFusionSimulated"
            :base-layer="baseLayerStatus"
            :base-layer-options="baseLayerOptions"
            :base-layer-selected="baseLayerSelection"
            :dem="demStatus"
            :models="twinModels"
            :metadata="twinMetadata"
            :assets="twinAssets"
            :inundation-playing="inundationPlaying"
            @update:tools="Object.assign(tools, $event)"
            @clear-measure="clearMeasure"
            @play-inundation="toggleInundationPlay"
            @select-base-layer="baseLayerSelection = $event"
        />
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
                :hours="historyHours"
                :scenarios="scenarioData"
                :scenarios-loading="scenarioLoading"
                @load-scenarios="loadScenarios"
                @seek="timelineSeek"
                @toggle="toggleTimeline"
                @live="timelineLive"
                @range="setHistoryHours"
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
        <footer class="rt-footnote" :class="{ 'is-select': realSelection }">{{ realSelection ? `已选中：${realSelection.name}${realSelection.description ? ` · ${realSelection.description}` : ''}` : sceneLayer === 'real' ? '模型：瑞士罗桑大坝 · © swisstopo 公开数据 · 读数仍为平台当前水库' : platformMode ? '数据来源：平台 API' : standalone ? '未连接平台' : '程序化场景 · 天气来源见环境面板' }}</footer>
        <div v-if="narrating" class="rt-narration" data-testid="narration" role="status">
            <span class="rt-narration-step">{{ narrationIndex + 1 }} / {{ narrationLines.length }}</span>
            <p>{{ narrationLines[narrationIndex] }}</p>
        </div>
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
import FusionPanel from '../components/hud/FusionPanel.vue'
import DispatchPanel from '../components/hud/DispatchPanel.vue'
import FloodPanel from '../components/hud/FloodPanel.vue'
import Compass from '../components/hud/Compass.vue'
import WeirPanel from '../components/hud/WeirPanel.vue'
import SandboxPanel from '../components/hud/SandboxPanel.vue'
import ToolsPanel from '../components/hud/ToolsPanel.vue'
import EnvironmentPanel from '../components/hud/EnvironmentPanel.vue'
import { useWeather } from '../common/useWeather'
import { useDaylight } from '../common/useDaylight'
import { SITE_CONFIG } from '../data/site'
import { resolveQuality } from '../common/quality'
import { STATION_ANCHORS, STATION_LIMITS } from '../data/stations'
import { RESERVOIR, SCENARIO_DEFAULTS, advanceWaterBalance, advanceTailwater, tailwaterTarget, buildStationReadings, levelStatus, totalDischarge, volumeWan } from '../data/simulation'
import { configurePlatform, isPlatformReady, latestGate, latestLevel, latestRain, latestTailwater, levelToneFromSnapshot, loadTwinContext, loadTwinControlSandbox, loadTwinFlood, loadTwinGate, loadTwinScenarios, loadTwinWeir, mergeSnapshot } from '../common/platformAdapter'
import { bootstrapStandalonePlatform, isTwinAppStandalone, platformHomeUrl, renewStandalonePlatform, RENEW_MS } from '../common/platformSession'
import { weatherConditionLabel } from '../data/weather.js'
import { buildTimeline, formatFrameTime, frameSpanLabel, parseTs, toneForLevel, trendOf } from '../common/timeline'
import { createProjector, projectObjects } from '../common/geo.js'
import { faceY, layoutExtraStations } from '../common/stationLayout.js'
import { terrainHeight, SCENE, TERRAIN_BOUNDS } from '../common/terrain.js'

const initialTarget = [-48, 22, -145]
// 相机落点必须绑定稳定引用：模板里写数组字面量时，每次重渲染（时钟 250ms 一次、
// 平台取数 10s 一次）都会产生一个新数组，三维渲染器把它当成新位置重新写进相机，
// 与镜头飞行动画抢控制权，表现为点水尺/巡航后镜头被拉回远景。initialTarget 同理。
const initialCameraPosition = [350, 245, 445]
// 必须声明在 useWeather 之前：下面的 disallowDirectProvider 是立即求值的回调
// （data/weather.js 会同步调用它），放到后面会撞进暂时性死区，整个场景起不来。
const platformMode = ref(false)
const { weather, mode: weatherMode, statusText: weatherStatus, error: weatherError, canFollow,
    refresh: refreshWeather, setManual, setMode: setWeatherMode } = useWeather(SITE_CONFIG, {
        // 平台模式受 CSP 限制且须离线交付，禁止直连 open-meteo，只允许站内代理
        disallowDirectProvider: () => platformMode.value,
    })
const { daylight, timestamp: daylightTimestamp, timeMode, playing: timePlaying, minute: timeMinute, dateLabel, timeLabel, locationLabel,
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
    toneMappingExposure: 0.82,
    shadowMapType: PCFSoftShadowMap,
})

const viewExposure = ref('auto')
// 只调渲染曝光，不改太阳、天气、相机、现场读数或回放时间。
watch(() => [viewExposure.value, daylight.value?.daylightFactor], ([mode, day]) => {
    const daylightFactor = Number.isFinite(day) ? Math.max(0, Math.min(1, day)) : 1
    canvasState.toneMappingExposure = mode === 'original' ? 0.82 : mode === 'bright' ? 1.5 : 0.82 + (1 - daylightFactor) * 0.46
}, { immediate: true })

const BASE_RAIN = 0
const scenario = reactive({ ...SCENARIO_DEFAULTS })
const hydro = ref(createHydroState({ ...SCENARIO_DEFAULTS, level: SCENARIO_DEFAULTS.levelTarget, rain: BASE_RAIN }))
const accumulatedRain = ref(0)
const hydroWeather = ref(false)
const sceneWeather = computed(() => hydroWeather.value
    ? { ...weather.value, condition: rain.value > 0.1 ? 'rain' : 'cloudy', cloudCover: rain.value > 0.1 ? 100 : 75,
        intensity: Math.min(1, rain.value / 80), source: 'manual', label: '水文情景天气' }
    : weather.value)
function overrideWeather(patch) {
    hydroWeather.value = false
    setManual(patch)
}
function overrideWeatherMode(mode) {
    hydroWeather.value = false
    setWeatherMode(mode)
}

// 实景层用的是瑞士罗桑大坝的公开模型，只是本水库的替身。太阳位置必须按平台站址算，
// 否则 HUD 显示「白昼 14:07」时，瑞士当地还是日出前，模型会黑成一片。
const realSceneSun = (() => {
    const coordinates = SITE_CONFIG.coordinates
    const source = Number.isFinite(coordinates?.lat) && Number.isFinite(coordinates?.lon)
        ? { ...SITE_CONFIG.coordinates, timezone: SITE_CONFIG.timezone }
        : { ...SITE_CONFIG.solarFallback.coordinates, timezone: SITE_CONFIG.solarFallback.timezone }
    return `${source.lat},${source.lon},${source.timezone}`
})()
const realFrameSrc = `/cesium-preview/real.html?bare=1&sun=${encodeURIComponent(realSceneSun)}`
const liveLevel = ref(scenario.levelTarget)
const rain = ref(BASE_RAIN)
const stations = ref([])
// 平台里没有固定锚点的测站：按类型示意布点，站码与读数是平台真实值。
const extraStations = ref([])
const stationPool = computed(() => extraStations.value.length
    ? [...stations.value, ...extraStations.value]
    : stations.value)
/** 有视频水尺对照的测站在详情卡里多一行读数，场景标签仍只显示主读数。 */
const allStations = computed(() => {
    const pool = stationPool.value
    if (!gaugeRows.value.length) return pool
    const byPlatform = new Map(gaugeRows.value.map((row) => [Number(row.stationId), row]))
    return pool.map((station) => (
        station.platformId && byPlatform.has(Number(station.platformId))
            ? { ...station, videoCompare: byPlatform.get(Number(station.platformId)) }
            : station
    ))
})
const history = reactive({})
const playing = ref(false)
const elapsed = ref(0)
const activePreset = ref('idle')
const notice = ref('上下游水尺 · 选择降雨涨水、开闸退水或完整情景')
const selectedId = ref('')
const focus = reactive({ id: '', nonce: 0 })
const cruise = ref(false)
const narrating = ref(false)
const narrationIndex = ref(0)
let narrationTimer = null
const resetNonce = ref(0)
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const clock = ref(timeFormatter.format(new Date()))
const updatedAt = ref(clock.value)
const platformSite = ref(null)
const platformUpdatedAt = ref('')
const platformError = ref('')
const platformTone = ref('normal')
const platformHome = platformHomeUrl()
const standalone = ref(false)
// 平台大屏：父窗口加载时带 ?screen=1。仅这一种情况需要自带的"返回后台"。
const screenMode = ref(false)
// 平台大屏里有可用的实景模型图层时，父窗口会带 ?real=1，HUD 才出现切换入口。
const realSceneAvailable = ref(false)
// 场景图层：sim 是程序化孪生，real 是瑞士罗桑大坝公开数据。只换模型，HUD 与面板不换。
const sceneLayer = ref('sim')
const realMounted = ref(false)
const realFrameRef = ref(null)
const realSelection = ref(null)
let realSelectionTimer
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
const videoGauge = ref([])
const videoSources = ref([])
const inspection = ref(null)
const dispatchInfo = ref(null)
const assimilation = ref(null)
const twinModels = ref(null)
const twinMetadata = ref(null)
const twinAssets = ref([])
const scenarioData = ref(null)
const weirData = ref(null)
const gateDetail = ref(null)
const scenarioLoading = ref(false)
const accessSites = ref([])
const historyHours = ref(48)
const objects = ref([])
const tools = reactive({
    sliceOn: false,
    sliceZ: 90,
    measureOn: false,
    elevationOn: false,
    inundationOn: false,
    inundationLevel: 184,
    seepageOn: false,
    flowOn: true,
    videoFusionOn: false,
    trackOn: false,
})
const measureResult = ref(null)
const elevationAt = ref(null)
const worldRef = ref(null)
const baseLayerStatus = ref(null)
const baseLayerSelection = ref(SITE_CONFIG.baseLayer?.selected || '')
const baseLayerOptions = computed(() => (SITE_CONFIG.baseLayer?.options || []).filter((option) => option?.url))
const baseLayerConfig = computed(() => ({ ...SITE_CONFIG.baseLayer, selected: baseLayerSelection.value }))
const videoCalibrated = computed(() => {
    const corners = SITE_CONFIG.videoFusion?.corners
    return Array.isArray(corners) && corners.length === 4 && corners.every((corner) => Number.isFinite(Number(corner?.x)))
})
const demStatus = ref(null)
const inundationPlaying = ref(false)
let inundationTimer = null
/** 平台视频来源（含明确标注的演示回放）；没有可播地址的通道只显示未接入。 */
const platformCameras = computed(() => (videoSources.value || []).map((item) => ({
    id: item.code || `src-${item.id}`,
    label: item.name,
    url: item.url || '',
    type: 'mp4',
    simulated: Boolean(item.simulated),
    simulatedNote: item.simulated ? '同源演示回放' : '',
    sourceLabel: item.label || (item.url ? '演示回放' : '未接入'),
    channelStatus: item.status,
})))
const cameras = computed(() => [...(SITE_CONFIG.cameras ?? []), ...platformCameras.value])
/** 只在有可播地址时才允许投影；合成/回放源会带 simulated 标记，三维里也要写清楚。 */
const videoFusionUrl = computed(() => cameras.value.find((item) => typeof item?.url === 'string' && item.url.trim())?.url?.trim() || '')
const videoFusionSimulated = computed(() => Boolean(cameras.value.find((item) => typeof item?.url === 'string' && item.url.trim())?.simulated))
const rehearsal = reactive({ active: false, done: false, progress: 0, level: null, gate: null })
let rehearsalTimer = null
/** 洪水演进：断面数据来自平台，三维只负责叠地形与时间推进。 */
const floodState = reactive({ visible: false, playing: false, loading: false, timeMin: 0, data: null, error: '' })
let floodTimer = null
/** 闸门控制沙盘：全程只改画面，不下发指令、不写库。 */
const sandboxState = reactive({ active: false, playing: false, loading: false, index: 0, data: null, error: '' })
let sandboxTimer = null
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
// 特征水位对比只挂在库水位站上：数据来自平台 /twin/context 的派生量，演示模式与
// 其他测点（渗压/位移/闸门）没有这套特征水位，传 null 让 StationDetail 不渲染。
const levelReference = computed(() => {
    if (!platformMode.value || selectedStation.value?.id !== 'level') return null
    if (!platformLevels.value && !platformDerived.value) return null
    return { site: platformLevels.value, derived: platformDerived.value }
})
// 浸润线挂在渗压站上：优先取该测点归属的断面，测点没进断面时退回第一个可用断面。
// 主站 seep 的 demo 对象不带 metric，得按 id 识别；补充渗压计（extraStations）有 metric。
const phreaticSectionChoice = ref(null)
const phreaticSections = computed(() => {
    const safety = platformContext.value?.safety
    return Array.isArray(safety?.sections) ? safety.sections : []
})
const phreaticPayload = computed(() => {
    const station = selectedStation.value
    if (!platformMode.value || !station) return null
    if (station.id !== 'seep' && station.metric !== 'pore_pressure') return null
    const safety = platformContext.value?.safety
    if (!safety) return null
    const sections = phreaticSections.value
    if (!sections.length) return { available: false, reason: safety.reason, note: safety.note }
    const chosen = phreaticSectionChoice.value
    if (chosen !== null) {
        const match = sections.find((item) => item.section.id === chosen)
        if (match) return match
    }
    const pid = station.platformId
    return sections.find((item) => (item.points || []).some((point) => point.station_id === pid))
        || sections.find((item) => (item.skipped || []).some((point) => point.station_id === pid))
        || sections[0]
})
// 切到别的渗压站时回到该站所在断面，避免手动选择跨站残留。
watch(selectedId, () => { phreaticSectionChoice.value = null })
// 闸门站下钻：开度标尺量程取测站配置（米或百分比都支持），全孔列表按孔号排序，
// 合计流量用出库流量站现值——没有流量站就如实标「未接入」，不做折算。
/** 各孔开度：三维闸叶按孔号独立驱动，缺孔号时回退到全局开度。 */
const gateOpenings = computed(() => {
    const result = {}
    for (const station of [...stations.value, ...extraStations.value]) {
        if (station.metric !== 'gate' && station.id !== 'gate') continue
        const gateNo = station.platform?.gate_no
        const value = Number(String(station.text).replace(/[^0-9.\-]/g, ''))
        if (gateNo && Number.isFinite(value)) result[String(gateNo)] = value
    }
    return result
})
const gatePayload = computed(() => {
    const station = selectedStation.value
    if (!platformMode.value || !station) return null
    if (station.id !== 'gate' && station.metric !== 'gate') return null
    const all = [...stations.value, ...extraStations.value]
    const toNumber = (value) => {
        const number = Number(value)
        return Number.isFinite(number) ? number : null
    }
    const toGate = (item) => {
        const platform = item.platform || {}
        const detail = (gateDetail.value?.gates || []).find((row) => row.station_id === item.platformId)
        const opening = toNumber(String(item.text).replace(/[^0-9.\-]/g, ''))
        const openingMax = toNumber(platform.opening_max_m)
        const sill = toNumber(platform.sill_elevation)
        const openHeight = opening !== null && openingMax !== null ? (opening / 100) * openingMax : null
        return {
            key: item.id,
            gateNo: platform.gate_no || '',
            label: `${platform.gate_no ? `${platform.gate_no} 号孔 · ` : ''}${item.name}`,
            text: item.text,
            unit: item.unit || '%',
            opening,
            openingMax,
            openHeight,
            sillElevation: sill,
            gateHeight: toNumber(platform.gate_height_m),
            gateWidth: toNumber(platform.gate_width_m),
            openElevation: openHeight !== null && sill !== null ? sill + openHeight : null,
            maxElevation: openingMax !== null && sill !== null ? sill + openingMax : null,
            flow_m3s: detail?.flow_m3s ?? null,
            flowSource: detail?.flow_source ?? null,
            flowConfigured: detail?.configured ?? false,
            missing: detail?.missing || [],
            coefficient: detail?.coefficient ?? platform.gate_coefficient ?? null,
            head_m: detail?.head_m ?? null,
            isCurrent: item.id === station.id,
        }
    }
    const gates = all
        .filter((item) => item.id === 'gate' || item.metric === 'gate')
        .map(toGate)
        .sort((a, b) => Number(a.gateNo || 0) - Number(b.gateNo || 0))
    const flow = all.find((item) => item.id === 'out' || item.metric === 'flow')
    const currentGate = gates.find((item) => item.isCurrent) || toGate(station)
    return {
        current: { ...currentGate, name: station.name, rangeMin: station.platform?.range_min ?? 0, rangeMax: station.platform?.range_max ?? 100 },
        gates,
        flow: flow && flow.text ? { text: flow.text, unit: flow.unit || 'm³/s' } : null,
    }
})
const weirPayload = computed(() => {
    const station = selectedStation.value
    if (!platformMode.value || !station) return null
    const isWeir = station.id === 'seepage' || station.metric === 'seepage_flow' || station.metric === 'weir_head'
    return isWeir ? weirData.value : null
})
const floodLimit = computed(() => platformSite.value?.flood_limit_level ?? null)
const videoChannels = computed(() => (platformContext.value?.objects || []).filter((item) => item.kind === 'video'))
/** 视频水尺与传感器对照：只做展示，不写监测主链，也不把不可比的值硬算差。 */
const gaugeRows = computed(() => {
    // 视频水尺所在站没有有效水位读数时，用本站主水位站做对照基准，避免拿 0 值算出差值。
    const primaryLevel = stations.value.find((station) => station.id === 'level')
    return (videoGauge.value || []).map((item) => {
        const station = stationPool.value.find(
            (entry) => entry.platformId && Number(entry.platformId) === Number(item.station_id),
        )
        const ownValue = station && Number.isFinite(Number(station.value)) && Number(station.value) > 0
            ? Number(station.value)
            : null
        const sensorValue = ownValue ?? (
            primaryLevel && Number.isFinite(Number(primaryLevel.value)) ? Number(primaryLevel.value) : null
        )
        const videoValue = item.converted_level_m ?? item.raw_level_m ?? null
        const comparable = Boolean(item.comparable) && videoValue !== null && sensorValue !== null
        const diff = comparable ? Number(videoValue) - sensorValue : null
        const abs = diff === null ? null : Math.abs(diff)
        return {
            stationId: item.station_id,
            name: item.station_name || station?.name || `测站 ${item.station_id}`,
            unit: item.unit || 'm',
            videoValue,
            sensorValue,
            sensorName: ownValue !== null ? (station?.name || item.station_name) : (primaryLevel?.name || '主水位站'),
            diffText: diff === null ? '不可比' : `${diff > 0 ? '+' : ''}${diff.toFixed(2)} m`,
            tone: abs === null ? 'normal' : abs > 0.2 ? 'danger' : abs > 0.1 ? 'warn' : 'normal',
            isSample: Boolean(item.is_sample),
            badge: item.is_sample
                ? '样例'
                : item.comparable
                    ? (item.calibration_status === 'validated' ? '已比测' : '已配置')
                    : '未标定',
        }
    })
})
const platformAlarms = computed(() => {
    const alarms = platformContext.value?.alarms || []
    return alarms
        .map((alarm) => {
            const station = allStations.value.find((item) => item.platform && Number(item.platform.id) === Number(alarm.station_id))
            return { ...alarm, stationId: station?.id || '', stationName: station?.name || '' }
        })
        .filter((alarm) => alarm.stationId)
})
/** 巡检轨迹：把近 48 小时有坐标的巡检记录按台账配准落到示意地形上。 */
const trackPoints = computed(() => {
    const track = inspection.value?.track || []
    if (!track.length) return []
    const project = createProjector(SITE_CONFIG.geoAnchor)
    const points = []
    for (const item of track) {
        const point = project(Number(item.lon), Number(item.lat))
        if (!point) continue
        points.push({
            x: point.x,
            y: terrainHeight(point.x, point.z) + 1.2,
            z: point.z,
            status: item.status,
            recordedAt: item.recorded_at,
        })
    }
    return points
})
/** 渗流剖面：把渗压测点按 z 排到下游坝坡上插值，明确是示意剖面。 */
const seepageStations = computed(() => allStations.value
    .filter((station) => station.metric === 'pore_pressure' || station.kind === 'seep')
    .map((station) => {
        const anchor = station.layout || STATION_ANCHORS[station.id]
        if (!anchor) return null
        const value = Number(station.value)
        if (!Number.isFinite(value)) return null
        return { id: station.id, name: station.name, value, x: 62, z: anchor.z }
    })
    .filter(Boolean)
    .sort((a, b) => a.z - b.z)
    .map((item) => ({ ...item, y: faceY(item.z) })))
const readouts = computed(() => ({    level: liveLevel.value,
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
        ? `预报帧 · ${platformUpdatedAt.value}`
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

async function loadScenarios() {
    if (!platformMode.value || scenarioLoading.value) return
    scenarioLoading.value = true
    try {
        scenarioData.value = await loadTwinScenarios(24)
    } catch (error) {
        scenarioData.value = { available: false, reason: `情景对比失败：${error?.message || error}`, scenarios: [] }
    } finally {
        scenarioLoading.value = false
    }
}

function applyTwinContext(context) {
    platformContext.value = context
    platformSite.value = context.site || null
    platformLevels.value = context.site || null
    platformDerived.value = context.derived || null
    videoGauge.value = Array.isArray(context.video_gauge) ? context.video_gauge : []
    videoSources.value = Array.isArray(context.video_sources) ? context.video_sources : []
    inspection.value = context.inspection || null
    dispatchInfo.value = context.dispatch || null
    assimilation.value = context.assimilation || null
    twinModels.value = context.models || null
    twinMetadata.value = context.metadata || null
    twinAssets.value = Array.isArray(context.assets) ? context.assets : []
    accessSites.value = Array.isArray(context.sites) ? context.sites : []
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
    // 隐患挂在巡检点坐标上；没有坐标的隐患不硬造位置。
    const hazardObjects = (context.inspection?.hazards || [])
        .filter((hazard) => Number.isFinite(Number(hazard.lon)) && Number.isFinite(Number(hazard.lat)))
        .map((hazard) => ({
            kind: 'hazard',
            id: hazard.id,
            code: `HZ-${hazard.id}`,
            name: hazard.title,
            lon: Number(hazard.lon),
            lat: Number(hazard.lat),
            status: hazard.status,
            risk_level: hazard.severity,
            detail: `隐患 · ${hazard.severity} · ${hazard.status} · ${hazard.point_name || '未关联巡检点'}`,
        }))
    // 巡检点带上最近一次记录，对象卡片才能回答“上次谁来过、结果如何”。
    const lastByPoint = new Map((context.inspection?.points || []).map((item) => [Number(item.point_id), item]))
    const platformObjects = (context.objects || []).map((item) => {
        if (item.kind !== 'inspection') return item
        const last = lastByPoint.get(Number(item.id))
        return last
            ? { ...item, last_status: last.last_status, last_at: last.last_at, last_by: last.last_by }
            : item
    })
    objects.value = projectObjects([...platformObjects, ...hazardObjects], SITE_CONFIG.geoAnchor)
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
async function refreshWeir() {
    try {
        weirData.value = await loadTwinWeir()
    } catch (error) {
        weirData.value = { configured: false, available: false, reason: `量水堰数据加载失败：${error?.message || error}` }
    }
}
async function refreshGateDetail() {
    try {
        gateDetail.value = await loadTwinGate()
    } catch (error) {
        gateDetail.value = { available: false, reason: `闸门数据加载失败：${error?.message || error}`, gates: [] }
    }
}
async function refreshPlatform() {
    // 推演期间暂停平台覆盖，否则每 10 秒会把推演水位改回实时值。
    if (rehearsal.active || sandboxState.active) return
    if (!isPlatformReady() || platformRefreshing) return
    platformRefreshing = true
    try {
        const [context] = await Promise.all([loadTwinContext({ hours: historyHours.value, points: 240 }), refreshWeir(), refreshGateDetail()])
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
function setHistoryHours(hours) {
    const value = Number(hours)
    if (!Number.isFinite(value) || value === historyHours.value) return
    historyHours.value = value
    timeline.active = false
    timeline.playing = false
    if (platformMode.value) void refreshPlatform()
}
/** 多库切换：内嵌时由平台父窗口换库并重新授权；独立页按 site_id 重载。 */
function switchSite(nextId) {
    const id = Number(nextId)
    if (!Number.isFinite(id) || id === Number(platformSite.value?.id)) return
    if (typeof window !== 'undefined' && window.parent !== window) {
        window.parent.postMessage({ type: 'ros:request-site', siteId: id }, platformOrigin || window.location.origin)
        return
    }
    const url = new URL(window.location.href)
    url.searchParams.set('site_id', String(id))
    window.location.href = url.toString()
}

function onMeasure(payload) {
    measureResult.value = payload || null
}
function onElevation(value) {
    elevationAt.value = Number.isFinite(value) ? value : null
}
function clearMeasure() {
    measureResult.value = null
    worldRef.value?.clearMeasure?.()
}

/** 淹没演进：把推演水位从当前值抬到坝顶，停止后停在最终水位。 */
function toggleInundationPlay() {
    if (inundationPlaying.value) {
        if (inundationTimer) clearInterval(inundationTimer)
        inundationTimer = null
        inundationPlaying.value = false
        return
    }
    if (!tools.inundationOn) tools.inundationOn = true
    inundationPlaying.value = true
    const crest = Number(platformSite.value?.crest_elevation || 188)
    inundationTimer = setInterval(() => {
        if (!tools.inundationOn) {
            toggleInundationPlay()
            return
        }
        const next = Number(tools.inundationLevel) + 0.15
        if (next >= crest) {
            tools.inundationLevel = crest
            toggleInundationPlay()
            return
        }
        tools.inundationLevel = Number(next.toFixed(1))
    }, 420)
}

/**
 * 调度方案回放推演：以当前水位与开度为起点，按简化水量平衡推进到指令开度。
 * 只影响画面与推演读数，不生成指令、不写监测主链、不改变平台数据。
 */
function startRehearsal() {
    const order = dispatchInfo.value?.order
    const target = Number(order?.target_opening_pct)
    if (!Number.isFinite(target)) return
    stopRehearsal(true)
    stopSandbox()
    timeline.active = false
    timeline.playing = false
    rehearsal.active = true
    rehearsal.done = false
    rehearsal.progress = 0
    rehearsal.level = liveLevel.value
    rehearsal.gate = scenario.gate
    const inflow = totalDischarge(liveLevel.value, scenario.gate)
    let level = liveLevel.value
    let gate = scenario.gate
    let step = 0
    const totalSteps = 120
    const targetLevel = Number(order?.target_level)
    if (platformTimer) {
        clearInterval(platformTimer)
        platformTimer = null
    }
    notice.value = '调度方案回放推演 · 不生成指令、不自动执行闸门'
    rehearsalTimer = setInterval(() => {
        step += 1
        gate += (target - gate) * 0.12
        const result = advanceWaterBalance({ level, gate, inflow }, 300)
        level = result.level
        scenario.gate = gate
        liveLevel.value = level
        hydro.value = {
            ...hydro.value,
            tailwater: advanceTailwater(hydro.value.tailwater, totalDischarge(level, gate), 300),
        }
        rehearsal.level = level
        rehearsal.gate = gate
        rehearsal.progress = step / totalSteps
        if (step >= totalSteps || (Number.isFinite(targetLevel) && level <= targetLevel)) finishRehearsal()
    }, 250)
    notifyPlatformState()
}

function finishRehearsal() {
    if (rehearsalTimer) clearInterval(rehearsalTimer)
    rehearsalTimer = null
    rehearsal.active = false
    rehearsal.done = true
    if (platformMode.value && !platformTimer) {
        platformTimer = setInterval(refreshPlatform, 10000)
        void refreshPlatform()
    }
}

function stopRehearsal(silent = false) {
    if (rehearsalTimer) clearInterval(rehearsalTimer)
    rehearsalTimer = null
    if (rehearsal.active) {
        rehearsal.active = false
        if (!silent) rehearsal.done = false
    }
    if (!silent && platformMode.value && !platformTimer) {
        platformTimer = setInterval(refreshPlatform, 10000)
        void refreshPlatform()
    }
}

/* ================= 洪水演进（平台模型 + 本地地形求交） ================= */
const FLOOD_Z_START = SCENE.dam.zToe
const FLOOD_Z_END = TERRAIN_BOUNDS.maxZ

/** 把断面里程按演示场景比例压到 z 轴；三维里的距离是示意的，面板里仍显示真实里程。 */
function floodSections(data) {
    const sections = Array.isArray(data?.sections) ? data.sections : []
    const reach = Number(data?.params?.length_m) || 5000
    return sections.map((section) => {
        const fraction = Math.max(0, Math.min(1, Number(section.distance_m) / reach))
        return {
            z: FLOOD_Z_START + fraction * (FLOOD_Z_END - FLOOD_Z_START),
            depth: Number(section.peak_depth_m) || 0,
            arrivalMin: Number(section.arrival_min) || 0,
        }
    })
}
const floodProp = computed(() => ({
    visible: floodState.visible,
    timeMin: floodState.timeMin,
    sections: floodSections(floodState.data),
}))
function floodHorizon() {
    const arrivals = (floodState.data?.sections || []).map((section) => Number(section.arrival_min) || 0)
    return Math.max(10, Math.ceil(Math.max(0, ...arrivals) + 6))
}
async function startFlood(release) {
    if (!platformMode.value || floodState.loading) return
    floodState.loading = true
    floodState.error = ''
    try {
        const data = await loadTwinFlood({ release, sections: 12, length: 5000 })
        floodState.data = data
        floodState.timeMin = 0
        floodState.visible = Boolean(data.available)
        floodState.playing = Boolean(data.available)
        if (data.available) {
            notice.value = `洪水演进 · 泄量 ${data.release_m3s} m³/s · 简化运动波推演，不用于转移安置`
            startFloodTimer()
        } else {
            notice.value = `洪水演进不可用：${data.reason}`
        }
    } catch (error) {
        floodState.error = error?.message || '洪水演进取数失败'
        floodState.visible = false
        floodState.playing = false
    } finally {
        floodState.loading = false
    }
}
function startFloodTimer() {
    if (floodTimer) clearInterval(floodTimer)
    const horizon = floodHorizon()
    floodTimer = setInterval(() => {
        if (!floodState.playing) return
        const next = floodState.timeMin + 0.8
        if (next >= horizon) {
            floodState.timeMin = horizon
            floodState.playing = false
            return
        }
        floodState.timeMin = Number(next.toFixed(2))
    }, 120)
}
function toggleFloodPlay() {
    if (!floodState.data?.available) return
    if (!floodState.playing && floodState.timeMin >= floodHorizon() - 0.01) floodState.timeMin = 0
    floodState.playing = !floodState.playing
    startFloodTimer()
}
function seekFlood(value) {
    floodState.timeMin = Math.max(0, Number(value) || 0)
    floodState.playing = false
}
function stopFlood() {
    if (floodTimer) clearInterval(floodTimer)
    floodTimer = null
    floodState.visible = false
    floodState.playing = false
    floodState.timeMin = 0
}

/* ================= 闸门控制沙盘 ================= */
async function startSandbox(params) {
    if (!platformMode.value || sandboxState.loading) return
    stopRehearsal(true)
    sandboxState.loading = true
    sandboxState.error = ''
    try {
        const data = await loadTwinControlSandbox(params)
        sandboxState.data = data
        if (!data.configured) {
            sandboxState.error = data.reason || '沙盘不可用'
            sandboxState.active = false
            sandboxState.playing = false
            return
        }
        timeline.active = false
        timeline.playing = false
        sandboxState.active = true
        sandboxState.playing = true
        sandboxState.index = 0
        applySandboxFrame(0)
        startSandboxTimer()
    } catch (error) {
        sandboxState.error = error?.message || '沙盘取数失败'
    } finally {
        sandboxState.loading = false
    }
}
function applySandboxFrame(index) {
    const steps = sandboxState.data?.steps || []
    if (!steps.length) return
    const clamped = Math.max(0, Math.min(index, steps.length - 1))
    const step = steps[clamped]
    sandboxState.index = clamped
    liveLevel.value = step.level_m
    scenario.gate = step.opening_pct
    hydro.value = { ...hydro.value, tailwater: tailwaterTarget(step.outflow_m3s) }
    platformTone.value = toneForLevel(step.level_m, floodLimit.value)
    platformUpdatedAt.value = `沙盘第 ${step.t_min} 分钟`
    notice.value = `控制沙盘 · 第 ${step.t_min} 分钟 · 开度 ${step.opening_pct}% · 未下发指令`
}
function startSandboxTimer() {
    if (sandboxTimer) clearInterval(sandboxTimer)
    sandboxTimer = setInterval(() => {
        if (!sandboxState.playing) return
        const steps = sandboxState.data?.steps || []
        if (sandboxState.index >= steps.length - 1) {
            sandboxState.playing = false
            return
        }
        applySandboxFrame(sandboxState.index + 1)
    }, 150)
}
function toggleSandbox() {
    if (!sandboxState.data?.configured) return
    const steps = sandboxState.data.steps || []
    if (!sandboxState.playing && sandboxState.index >= steps.length - 1) applySandboxFrame(0)
    sandboxState.playing = !sandboxState.playing
    sandboxState.active = true
    startSandboxTimer()
}
function stopSandbox() {
    if (sandboxTimer) clearInterval(sandboxTimer)
    sandboxTimer = null
    sandboxState.playing = false
    sandboxState.active = false
    sandboxState.index = 0
    sandboxState.data = null
    sandboxState.error = ''
    if (platformMode.value) void refreshPlatform()
}

/**
 * 把当前画面压缩成一段文字交给平台助手：水库、水情、选中测点、时间帧、融合状态。
 * 只描述画面里已有的东西，不替用户补数据。
 */
function openAssistant() {    if (typeof window === 'undefined' || window.parent === window) {
        notice.value = '请在平台大屏内使用 AI 问数'
        return
    }
    const station = selectedStation.value
    const frame = timeline.frames[timeline.index]
    const fused = assimilation.value?.water_level
    const lines = [
        `水库：${platformSite.value?.name || '未知'}（id ${platformSite.value?.id ?? '未知'}）`,
        `当前水位 ${Number(liveLevel.value).toFixed(2)} m；汛限 ${platformSite.value?.flood_limit_level ?? '未登记'} m；闸门开度 ${Number(scenario.gate).toFixed(0)}%。`,
        station
            ? `选中测点：${station.name}（${station.code || '无站码'}）读数 ${station.text} ${station.unit}；来源 ${station.source}。`
            : '当前未选中测点。',
        timeline.active && frame
            ? `时间轴定位在 ${formatFrameTime(frame.ts)}（${timeline.spanLabel}）。`
            : '时间轴为实时。',
        `共 ${allStations.value.length} 个测站，${platformAlarms.value.length} 条未闭环预警；融合水位 ${fused?.value ?? '无'} m（置信 ${fused?.confidence ?? '无'}）。`,
    ]
    window.parent.postMessage(
        { type: 'ros:open-assistant', context: lines.join('\n') },
        platformOrigin || window.location.origin,
    )
}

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
    scenarioData.value = null
    videoSources.value = []
    floodState.data = null
    floodState.visible = false
    floodState.playing = false
    floodState.timeMin = 0
    floodState.error = ''
    sandboxState.data = null
    sandboxState.active = false
    sandboxState.playing = false
    sandboxState.index = 0
    sandboxState.error = ''
    twinModels.value = null
    twinMetadata.value = null
    twinAssets.value = []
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
    if (event.data.type === 'ros:set-layer') {
        setSceneLayer(event.data.layer === 'real' ? 'real' : 'sim', false)
        return
    }
    if (event.data.type !== 'ros:auth') return
    startPlatformAuth({
        baseUrl: event.data.platformUrl || event.data.baseUrl,
        token: event.data.token,
        siteId: event.data.siteId,
    })
}

// 图层切换只发生在孪生页面内部：UI 留在原处，只把场景区的模型换成实景。
// 同时把当前图层告诉父窗口，让大屏 URL 与刷新/分享保持一致。
function setSceneLayer(next, broadcast = true) {
    if (next !== 'real' && next !== 'sim') return
    if (next === 'real' && !realSceneAvailable.value) return
    if (sceneLayer.value === next) return
    if (next === 'sim') realFrameRef.value?.contentWindow?.postMessage({ type: 'ros:view', view: 'cruise-off' }, window.location.origin)
    sceneLayer.value = next
    if (next === 'real') {
        // 巡航不停：换的是模型，HUD 上「停止巡航」按下去的那件事应该还在。
        // 先把图层状态画出来，下一拍再挂实景 iframe：Cesium 首次初始化与孪生共用
        // 一个主线程，同步挂载会把这次点击和 HUD 一起卡住几秒。
        if (!realMounted.value) window.setTimeout(() => { realMounted.value = true }, 50)
        window.setTimeout(() => {
            postToRealScene({ type: 'ros:view', view: cruise.value ? 'cruise' : 'cruise-off' })
            // 在孪生层里调过时间/天气的话，切回来要立刻对齐，不能等下一次变化。
            syncRealEnvironment(true)
        }, 80)
    }
    showScene()
    if (broadcast && typeof window !== 'undefined' && window.parent !== window) {
        window.parent.postMessage({ type: 'ros:switch-layer', layer: next }, platformOrigin || '*')
    }
}

function toggleSceneLayer() {
    setSceneLayer(sceneLayer.value === 'real' ? 'sim' : 'real')
}

// 实景 iframe 的按钮/快捷键落在它自己的文档里，经这里转给平台。
function onRealSceneMessage(event) {
    if (!realFrameRef.value || event.source !== realFrameRef.value.contentWindow) return
    if (event.origin !== window.location.origin) return
    if (event.data?.type === 'ros:exit-screen') requestExit()
    if (event.data?.type === 'ros:scene-ready') {
        // 场景就绪后把当前巡航状态补发一次，切层时正在巡航就接着巡航。
        postToRealScene({ type: 'ros:view', view: cruise.value ? 'cruise' : 'cruise-off' })
        syncRealEnvironment(true)
        return
    }
    if (event.data?.type === 'ros:cruise') {
        // 实景场景里直接拖一下会自己停巡航，HUD 的按钮状态要跟着回零。
        cruise.value = Boolean(event.data.on)
        if (platformMode.value) notifyPlatformState()
        return
    }
    if (event.data?.type === 'ros:select-object') {
        // 实景层没有对象面板（外壳被 bare 隐藏），点选反馈走 HUD 底部这一行。
        const name = String(event.data.name || '')
        if (!name) return
        realSelection.value = { name, description: String(event.data.description || '') }
        clearTimeout(realSelectionTimer)
        realSelectionTimer = setTimeout(() => { realSelection.value = null }, 4000)
    }
}

// 实景层与孪生层共用同一套 HUD：视角、巡航这些动作在实景层转发给实景场景。
function postToRealScene(message) {
    if (sceneLayer.value !== 'real') return
    realFrameRef.value?.contentWindow?.postMessage(message, window.location.origin)
}

/** 把 HUD 正在显示的时刻与天气推给实景层，避免两个图层对不上（实景黑屏的根源）。 */
let lastRealEnvKey = ''
function syncRealEnvironment(force = false) {
    const timestamp = daylightTimestamp.value
    const condition = sceneWeather.value?.condition || 'clear'
    if (!Number.isFinite(timestamp)) return
    // 孪生的 daylight 每 250ms 心跳一次，但太阳位置按分钟变就够了：
    // 不节流会把 requestRender 打成每秒四次，白白耗电。
    const key = `${dateLabel.value}|${timeMinute.value}|${condition}`
    if (!force && key === lastRealEnvKey) return
    lastRealEnvKey = key
    postToRealScene({ type: 'ros:env', timestamp, condition })
}
watch([daylightTimestamp, () => sceneWeather.value?.condition], () => {
    if (sceneLayer.value === 'real') syncRealEnvironment()
})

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
                ? '未登录平台'
                : result.reason === 'no_site'
                    ? '当前账号没有可访问的水库'
                    : `平台连接失败：${result.message || '请稍后重试'}`
            return
        }
        sessionAccessToken = result.accessToken
        sessionSiteId = result.siteId
        standaloneNotice.value = ''
        startPlatformAuth(result)
        scheduleSessionRenewal()
    } catch {
        standaloneNotice.value = '平台连接失败：无法访问平台接口'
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
            notice.value = '已到水位边界，计算暂停'
        }
    }
    refreshReadings()
}

/** 大屏讲解：镜头自动巡航，配四段口语化说明；数据都来自当前画面。 */
const narrationLines = computed(() => {
    const level = Number(liveLevel.value).toFixed(2)
    const limit = platformSite.value?.flood_limit_level
    const margin = limit == null ? null : Number(limit) - Number(liveLevel.value)
    return [
        `${platformSite.value?.name || '水库'}数字孪生：真实测站、水位过程与工程结构在同一画面。`,
        `当前水位 ${level} m${margin == null ? '' : `，距汛限 ${margin.toFixed(2)} m`}；右侧可对照视频水尺与传感器读数。`,
        '点任一测站可定位；分析工具支持剖切、量测、高程查询和淹没推演。',
        '预警、隐患与巡检轨迹都在图上；调度方案可回放推演，但不会自动生成指令或执行闸门。',
    ]
})

function toggleNarration() {
    if (narrating.value) {
        narrating.value = false
        if (narrationTimer) clearInterval(narrationTimer)
        narrationTimer = null
        setCruise(false)
        return
    }
    narrating.value = true
    narrationIndex.value = 0
    setCruise(true)
    if (narrationTimer) clearInterval(narrationTimer)
    narrationTimer = setInterval(() => {
        narrationIndex.value = (narrationIndex.value + 1) % narrationLines.value.length
    }, 7000)
}

function selectStation(id) {
    if (narrating.value) toggleNarration()
    if (!allStations.value.some((station) => station.id === id)) return
    selectedId.value = id
    selectedObjectKey.value = ''
    focus.id = id
    focus.nonce += 1
    setCruise(false)
    showScene()
    // 实景层也要跟着测点走：上游/下游水尺对应实景自己的水尺与尾水机位。
    // 换的只是模型，左侧列表点一下的反应应该一样。
    if (id === 'level' || id === 'tailwater') postToRealScene({ type: 'ros:view', view: id })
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
        notice.value = playing.value ? '参数已生效，按新的净入库量继续计算' : '参数已设定；点击播放查看水位联动'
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
    setCruise(!cruise.value)
}

/** 巡航状态只有一个来源：孪生自己巡航，实景层把同一件事交给实景场景。 */
function setCruise(next) {
    cruise.value = Boolean(next)
    if (cruise.value) clearSelection()
    showScene()
    postToRealScene({ type: 'ros:view', view: cruise.value ? 'cruise' : 'cruise-off' })
}
function resetView() {
    if (sceneLayer.value === 'real') {
        // 实景图层：复位交给实景场景自己回全景，孪生相机保持原样。
        postToRealScene({ type: 'ros:view', view: 'reset' })
        cruise.value = false
        return
    }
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
    realSceneAvailable.value = screenMode.value && params.get('real') === '1'
    if (realSceneAvailable.value && params.get('layer') === 'real') {
        // 首帧就落在实景图层：直接挂实景 iframe，不先渲染一遍孪生。
        sceneLayer.value = 'real'
        realMounted.value = true
    }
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
    window.addEventListener('message', onRealSceneMessage)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('keydown', onGlobalKeydown)
    notifyPlatformReady()
    if (isTwinAppStandalone()) void connectStandalone()
})
onBeforeUnmount(() => {
    if (timer) clearInterval(timer)
    if (platformTimer) clearInterval(platformTimer)
    if (inundationTimer) clearInterval(inundationTimer)
    if (narrationTimer) clearInterval(narrationTimer)
    if (floodTimer) clearInterval(floodTimer)
    if (sandboxTimer) clearInterval(sandboxTimer)
    stopRehearsal(true)
    stopSessionRenewal()
    window.removeEventListener('message', onPlatformMessage)
    window.removeEventListener('message', onRealSceneMessage)
    clearTimeout(realSelectionTimer)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('keydown', onGlobalKeydown)
    clearTimeout(qualityTimer)
    sceneResizeObserver?.disconnect()
    window.removeEventListener('resize', scheduleQualityRefresh)
    window.removeEventListener('orientationchange', scheduleQualityRefresh)
})
</script>

<style src="../components/hud/reservoir.css"></style>
