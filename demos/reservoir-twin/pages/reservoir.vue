<template>
    <main class="rt-root" data-testid="reservoir-root" :data-playing="playing" :data-preset="activePreset">
        <div class="rt-canvas" data-testid="reservoir-scene" role="region" aria-label="水库三维场景，可旋转缩放；也可使用监测列表定位测点">
            <TresCanvas v-bind="canvasState">
                <TresPerspectiveCamera :position="[350, 245, 445]" :fov="46" :near="0.5" :far="4000" />
                <OrbitControls
                    :make-default="true"
                    :enable-damping="true"
                    :damping-factor="0.06"
                    :max-distance="1200"
                    :min-distance="40"
                    :max-polar-angle="1.48"
                    :target="[-48, 22, -145]"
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
        <HudHeader
            :clock="clock"
            :level="liveLevel"
            :status="status"
            :cruise="cruise"
            @toggle-cruise="toggleCruise"
            @reset-view="resetView"
        />
        <AlarmBanner :level="liveLevel" :limit="RESERVOIR.floodLimit" :tone="status.tone" :has-detail="!!selectedStation" />
        <StationList :stations="stations" :selected-id="selectedId" :playing="playing" @select="selectStation" />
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
            :playing="playing"
            :elapsed="elapsed"
            :active-preset="activePreset"
            :notice="notice"
            @update="updateScenario"
            @preset="applyPreset"
            @toggle-play="togglePlay"
            @reset="resetScenario"
        />
        <footer class="rt-footnote">程序化场景 · 全部为演示数据 · 不用于调度决策</footer>
        <div class="rt-hint">拖动旋转 / 滚轮缩放 / 选择测点定位</div>
    </main>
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
import { RESERVOIR, SCENARIO_DEFAULTS, buildStationReadings, levelStatus, totalDischarge, volumeWan } from '../data/simulation'

const canvasState = reactive({
    clearColor: '#102330',
    shadows: true,
    alpha: false,
    antialias: true,
    dpr: 1,
    outputColorSpace: SRGBColorSpace,
    toneMapping: ACESFilmicToneMapping,
    toneMappingExposure: 0.98,
    shadowMapType: PCFSoftShadowMap,
})

const BASE_RAIN = 2.6
// 每个实际秒推进 60 个情景秒；仅在用户播放时计算，不模拟实时采集。
const STEP_SECONDS = 60
const presets = {
    routine: { label: '日常巡检', levelTarget: SCENARIO_DEFAULTS.levelTarget, gate: SCENARIO_DEFAULTS.gate, inflow: SCENARIO_DEFAULTS.inflow, rain: BASE_RAIN },
    storm: { label: '暴雨预警', levelTarget: 185.9, gate: 0, inflow: 760, rain: 13.2 },
    release: { label: '开闸泄洪', levelTarget: 187.0, gate: 65, inflow: 480, rain: 8.6 },
}
const scenario = reactive({ ...SCENARIO_DEFAULTS })
const liveLevel = ref(scenario.levelTarget)
const rain = ref(BASE_RAIN)
const stations = ref([])
const history = reactive({})
const playing = ref(false)
const elapsed = ref(0)
const activePreset = ref('routine')
const notice = ref('日常巡检 · 已载入基准，点击播放开始演示计算')
const selectedId = ref('')
const focus = reactive({ id: '', nonce: 0 })
const cruise = ref(false)
const resetNonce = ref(0)
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const clock = ref(timeFormatter.format(new Date()))
const updatedAt = ref(clock.value)
const statusMap = {
    normal: { label: '情景平稳', tone: 'normal' },
    warn: { label: '情景告警 · 超汛限', tone: 'warn' },
    danger: { label: '情景告警 · 高水位', tone: 'danger' },
}
const status = computed(() => statusMap[levelStatus(liveLevel.value)])
const dirty = computed(() =>
    liveLevel.value !== SCENARIO_DEFAULTS.levelTarget || scenario.gate !== SCENARIO_DEFAULTS.gate ||
    scenario.inflow !== SCENARIO_DEFAULTS.inflow || rain.value !== BASE_RAIN || elapsed.value > 0,
)
const selectedStation = computed(() => stations.value.find((item) => item.id === selectedId.value) || null)
const readouts = computed(() => ({
    level: liveLevel.value,
    volume: volumeWan(liveLevel.value),
    discharge: totalDischarge(liveLevel.value, scenario.gate),
    netFlow: scenario.inflow - totalDischarge(liveLevel.value, scenario.gate),
    rain: rain.value,
}))

function refreshReadings(resetHistory = false) {
    stations.value = buildStationReadings({ level: liveLevel.value, rain: rain.value, gate: scenario.gate, noise: false })
    for (const station of stations.value) {
        const value = Number(station.text)
        if (resetHistory || !history[station.id]) history[station.id] = [value]
        else {
            history[station.id].push(value)
            if (history[station.id].length > 30) history[station.id].shift()
        }
    }
    updatedAt.value = timeFormatter.format(new Date())
}
refreshReadings(true)

function tick() {
    if (!playing.value) return
    // 将净入库水量加入既有演示库容曲线，再二分反算水位。
    const currentVolume = volumeWan(liveLevel.value)
    const targetVolume = currentVolume + readouts.value.netFlow * STEP_SECONDS / 10000
    let low = RESERVOIR.deadLevel
    let high = 190
    const boundedVolume = Math.max(volumeWan(low), Math.min(volumeWan(high), targetVolume))
    if (Math.abs(targetVolume - currentVolume) > 1e-10) {
        if (targetVolume <= volumeWan(low)) liveLevel.value = low
        else if (targetVolume >= volumeWan(high)) liveLevel.value = high
        else {
            for (let i = 0; i < 36; i += 1) {
                const mid = (low + high) / 2
                if (volumeWan(mid) < boundedVolume) low = mid
                else high = mid
            }
            liveLevel.value = (low + high) / 2
        }
    }
    elapsed.value += STEP_SECONDS
    if (targetVolume <= volumeWan(RESERVOIR.deadLevel) || targetVolume >= volumeWan(190)) {
        playing.value = false
        notice.value = '已到演示水位边界，计算暂停；可手动设定水位后继续'
    }
    refreshReadings()
}

function selectStation(id) {
    if (!stations.value.some((station) => station.id === id)) return
    selectedId.value = id
    focus.id = id
    focus.nonce += 1
    cruise.value = false
}
function clearSelection() {
    selectedId.value = ''
    focus.id = ''
}
function updateScenario(key, value) {
    const ranges = { levelTarget: [168, 190], gate: [0, 100], inflow: [0, 800] }
    if (!ranges[key] || !Number.isFinite(value)) return
    scenario[key] = Math.max(ranges[key][0], Math.min(ranges[key][1], value))
    activePreset.value = 'custom'
    if (key === 'levelTarget') {
        liveLevel.value = scenario.levelTarget
        elapsed.value = 0
        refreshReadings(true)
        notice.value = '已设定起始水位并重置过程线；播放后由来水量与下泄量联动'
    } else {
        refreshReadings()
        notice.value = playing.value ? '参数已生效，按新的净入库量继续演示计算' : '参数已设定；点击播放查看水位联动'
    }
}
function applyPreset(id) {
    const preset = presets[id]
    if (!preset) return
    playing.value = false
    Object.assign(scenario, { levelTarget: preset.levelTarget, gate: preset.gate, inflow: preset.inflow })
    liveLevel.value = preset.levelTarget
    rain.value = preset.rain
    elapsed.value = 0
    activePreset.value = id
    refreshReadings(true)
    notice.value = `${preset.label} · 已重新载入，历史已重置，演示计算待播放`
    resetView()
}
function resetScenario() {
    applyPreset('routine')
    notice.value = '基准已恢复 · 水位、雨量、闸门、来水量及历史已即时重置'
}
function togglePlay() {
    playing.value = !playing.value
    notice.value = playing.value ? '演示计算播放中 · 每秒推进 1 分钟情景时间' : '演示计算已暂停 · 读数与情景时间保持不变'
}
function toggleCruise() {
    cruise.value = !cruise.value
    if (cruise.value) clearSelection()
}
function resetView() {
    cruise.value = false
    clearSelection()
    resetNonce.value += 1
}
let timer = null
onMounted(() => {
    timer = setInterval(() => {
        clock.value = timeFormatter.format(new Date())
        tick()
    }, 1000)
})
onBeforeUnmount(() => {
    if (timer) clearInterval(timer)
})
</script>

<style src="../components/hud/reservoir.css"></style>
