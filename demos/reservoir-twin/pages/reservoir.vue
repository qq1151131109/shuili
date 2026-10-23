<template>
    <div class="rt-root">
        <div class="rt-canvas">
            <TresCanvas v-bind="canvasState">
                <TresPerspectiveCamera :position="[242, 176, 312]" :fov="46" :near="0.5" :far="4000" />
                <OrbitControls
                    :make-default="true"
                    :enable-damping="true"
                    :damping-factor="0.06"
                    :max-distance="1200"
                    :min-distance="40"
                    :max-polar-angle="1.48"
                    :target="[-12, 22, -22]"
                />

                <ReservoirWorld
                    :level="liveLevel"
                    :gate="scenario.gate"
                    :stations="stations"
                    :selected-id="selectedId"
                    :focus="focus"
                    :cruise="cruise"
                    :reset-nonce="resetNonce"
                    @select="selectStation"
                />
            </TresCanvas>
        </div>

        <div class="rt-vignette" />

        <HudHeader
            :clock="clock"
            :level="liveLevel"
            :status="status"
            :cruise="cruise"
            @toggle-cruise="toggleCruise"
            @reset-view="resetView"
        />

        <AlarmBanner :level="liveLevel" :limit="RESERVOIR.floodLimit" :tone="status.tone" :clock="clock" />

        <StationList :stations="stations" :selected-id="selectedId" @select="selectStation" />

        <StationDetail
            v-if="selectedStation"
            :station="selectedStation"
            :history="history[selectedStation.id] || []"
            :limits="STATION_LIMITS[selectedStation.id]"
            :updated-at="updatedAt"
            @close="clearSelection"
        />

        <ScenarioPanel
            :scenario="scenario"
            :readouts="readouts"
            :dirty="dirty"
            @update="updateScenario"
            @reset="resetScenario"
        />

        <div class="rt-footnote">演示数据 · 非真实测值 · 场景为程序化生成</div>
        <div class="rt-hint">左键旋转 · 滚轮缩放 · 点击监测点查看详情</div>
    </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { ACESFilmicToneMapping, PCFSoftShadowMap, SRGBColorSpace } from 'three'
import { TresCanvas } from '@tresjs/core'
import { OrbitControls } from '@tresjs/cientos'
import ReservoirWorld from '../components/world/ReservoirWorld.vue'
import HudHeader from '../components/hud/HudHeader.vue'
import StationList from '../components/hud/StationList.vue'
import StationDetail from '../components/hud/StationDetail.vue'
import ScenarioPanel from '../components/hud/ScenarioPanel.vue'
import AlarmBanner from '../components/hud/AlarmBanner.vue'
import { STATION_LIMITS } from '../data/stations'
import {
    RESERVOIR,
    SCENARIO_DEFAULTS,
    buildStationReadings,
    levelStatus,
    seedHistory,
    totalDischarge,
    volumeWan,
} from '../data/simulation'

const canvasState = reactive({
    clearColor: '#0b1a24',
    shadows: true,
    alpha: false,
    antialias: true,
    useLegacyLights: false,
    outputColorSpace: SRGBColorSpace,
    toneMapping: ACESFilmicToneMapping,
    toneMappingExposure: 1.05,
    shadowMapType: PCFSoftShadowMap,
})

const scenario = reactive({ ...SCENARIO_DEFAULTS })
const liveLevel = ref(SCENARIO_DEFAULTS.levelTarget)
const rain = ref(2.6)
const stations = ref(buildStationReadings({ level: liveLevel.value, rain: rain.value, gate: 0, noise: false }))

const selectedId = ref('')
const focus = reactive({ id: '', nonce: 0 })
const cruise = ref(false)
const resetNonce = ref(0)
const clock = ref('')
const updatedAt = ref('')

const statusMap = {
    normal: { label: '正常运行', tone: 'normal' },
    warn: { label: '超汛限预警', tone: 'warn' },
    danger: { label: '红色预警', tone: 'danger' },
}

const status = computed(() => statusMap[levelStatus(liveLevel.value)])
const dirty = computed(
    () =>
        scenario.levelTarget !== SCENARIO_DEFAULTS.levelTarget ||
        scenario.gate !== SCENARIO_DEFAULTS.gate ||
        scenario.inflow !== SCENARIO_DEFAULTS.inflow,
)
const selectedStation = computed(() => stations.value.find((item) => item.id === selectedId.value) || null)
const readouts = computed(() => ({
    level: liveLevel.value,
    volume: volumeWan(liveLevel.value),
    discharge: totalDischarge(liveLevel.value, scenario.gate),
}))

// 历史曲线（每站 30 点）
const history = reactive({})
const historyVolatility = { level: 0.05, rain: 0.8, gate: 3, seep: 1.1, disp: 0.14, out: 6 }
for (const station of stations.value) {
    history[station.id] = seedHistory(station.value, station.decimals, historyVolatility[station.id] ?? 1)
}

function tick() {
    const delta = Math.max(-0.25, Math.min(0.25, scenario.levelTarget - liveLevel.value))
    liveLevel.value = Math.round((liveLevel.value + delta) * 1000) / 1000
    rain.value = Math.max(0, Math.min(14, rain.value + (Math.random() - 0.5) * 0.9))

    stations.value = buildStationReadings({
        level: liveLevel.value,
        rain: rain.value,
        gate: scenario.gate,
    })

    for (const station of stations.value) {
        const list = history[station.id]
        list.push(Number(station.text))
        if (list.length > 30) list.shift()
    }
    updatedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

function updateClock() {
    clock.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

function selectStation(id) {
    selectedId.value = id
    focus.id = id
    focus.nonce += 1
    cruise.value = false
}

function clearSelection() {
    selectedId.value = ''
}

function updateScenario(key, value) {
    scenario[key] = value
}

function resetScenario() {
    scenario.levelTarget = SCENARIO_DEFAULTS.levelTarget
    scenario.gate = SCENARIO_DEFAULTS.gate
    scenario.inflow = SCENARIO_DEFAULTS.inflow
}

function toggleCruise() {
    cruise.value = !cruise.value
}

function resetView() {
    resetNonce.value += 1
}

let timer = null
let clockTimer = null
onMounted(() => {
    updateClock()
    timer = setInterval(tick, 1000)
    clockTimer = setInterval(updateClock, 1000)
})
onBeforeUnmount(() => {
    if (timer) clearInterval(timer)
    if (clockTimer) clearInterval(clockTimer)
})
</script>

<style scoped>
.rt-root {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: #0b1a24;
    color: #dff5ff;
    font-family: 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', system-ui, sans-serif;
    user-select: none;
}
.rt-canvas {
    position: absolute;
    inset: 0;
}
.rt-vignette {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background:
        radial-gradient(120% 90% at 50% 45%, transparent 55%, rgba(2, 10, 16, 0.42) 100%),
        linear-gradient(180deg, rgba(3, 12, 18, 0.48) 0%, transparent 18%, transparent 78%, rgba(2, 10, 16, 0.5) 100%);
    z-index: 5;
}
.rt-footnote {
    position: absolute;
    left: 18px;
    bottom: 20px;
    font-size: 9px;
    letter-spacing: 0.6px;
    color: rgba(140, 190, 210, 0.42);
    z-index: 8;
}
.rt-hint {
    position: absolute;
    right: 18px;
    bottom: 20px;
    font-size: 9px;
    letter-spacing: 0.5px;
    color: rgba(140, 190, 210, 0.42);
    z-index: 8;
}
@media (max-width: 1180px) {
    .rt-footnote,
    .rt-hint {
        display: none;
    }
}
</style>
