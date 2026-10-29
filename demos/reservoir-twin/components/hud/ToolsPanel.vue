<template>
    <details class="rt-panel rt-tools" data-testid="tools-panel" :open="open" @toggle="open = $event.target.open">
        <summary class="rt-panel-head">
            <div>
                <h2>分析工具</h2>
                <p>剖切、量测、高程查询、淹没与流场</p>
            </div>
            <span class="rt-small-badge">{{ activeCount }} 项开启</span>
        </summary>
        <div class="rt-tools-body">
            <div class="rt-tool-row">
                <button type="button" class="rt-tool-toggle" :aria-pressed="tools.sliceOn" data-testid="tool-slice" @click="set('sliceOn', !tools.sliceOn)">剖切</button>
                <label v-if="tools.sliceOn" class="rt-tool-slider">位置
                    <input type="range" min="40" max="140" step="1" :value="tools.sliceZ" aria-label="剖切位置" @input="set('sliceZ', Number($event.target.value))" />
                    <span>{{ tools.sliceZ }}</span>
                </label>
            </div>
            <div class="rt-tool-row">
                <button type="button" class="rt-tool-toggle" :aria-pressed="tools.measureOn" data-testid="tool-measure" @click="set('measureOn', !tools.measureOn)">量测</button>
                <button type="button" class="rt-tool-toggle" :aria-pressed="tools.elevationOn" data-testid="tool-elevation" @click="set('elevationOn', !tools.elevationOn)">高程查询</button>
            </div>
            <p v-if="tools.measureOn" class="rt-tool-hint">在场景中依次点两个位置，显示水平距离和高差。</p>
            <p v-if="measure" class="rt-tool-result" data-testid="measure-result">
                水平 {{ measure.horizontal.toFixed(1) }} m · 高差 {{ measure.rise >= 0 ? '+' : '' }}{{ measure.rise.toFixed(1) }} m · 斜距 {{ measure.distance.toFixed(1) }} m
                <button type="button" class="rt-btn" @click="$emit('clear-measure')">清除</button>
            </p>
            <p v-if="tools.elevationOn" class="rt-tool-result" data-testid="elevation-result">
                光标高程：{{ elevation == null ? '移动鼠标到场景上' : `${elevation.toFixed(1)} m` }}
            </p>

            <div class="rt-tool-row">
                <button type="button" class="rt-tool-toggle" :aria-pressed="tools.inundationOn" data-testid="tool-inundation" @click="set('inundationOn', !tools.inundationOn)">淹没推演</button>
                <button type="button" class="rt-tool-toggle" :disabled="!tools.inundationOn" :aria-pressed="inundationPlaying" data-testid="tool-inundation-play" @click="$emit('play-inundation')">{{ inundationPlaying ? '停止演进' : '演进播放' }}</button>
                <label v-if="tools.inundationOn" class="rt-tool-slider">水位
                    <input type="range" min="168" max="188" step="0.2" :value="tools.inundationLevel" aria-label="淹没推演水位" @input="set('inundationLevel', Number($event.target.value))" />
                    <span>{{ Number(tools.inundationLevel).toFixed(1) }}</span>
                </label>
            </div>
            <p v-if="tools.inundationOn" class="rt-tool-hint">按示意地形高程判定的淹没范围，非实测淹没边界，不用于转移安置决策。</p>

            <div class="rt-tool-row">
                <button type="button" class="rt-tool-toggle" :aria-pressed="tools.seepageOn" data-testid="tool-seepage" @click="set('seepageOn', !tools.seepageOn)">渗流剖面</button>
                <button type="button" class="rt-tool-toggle" :aria-pressed="tools.flowOn" data-testid="tool-flow" @click="set('flowOn', !tools.flowOn)">泄流粒子</button>
                <button type="button" class="rt-tool-toggle" :aria-pressed="tools.trackOn" data-testid="tool-track" @click="set('trackOn', !tools.trackOn)">巡检轨迹</button>
                <button type="button" class="rt-tool-toggle" :disabled="!videoUrl" :aria-pressed="tools.videoFusionOn" data-testid="tool-video-fusion" @click="set('videoFusionOn', !tools.videoFusionOn)">视频融合</button>
            </div>
            <p v-if="tools.seepageOn" class="rt-tool-hint">按渗压测点插值的示意剖面，非实测渗流场。</p>
            <p v-if="tools.trackOn" class="rt-tool-hint">近 48 小时巡检记录按台账坐标示意配准，不是实测 GPS 原始轨迹。</p>
            <p v-if="!videoUrl" class="rt-tool-hint">未配置视频源，无法投影；接入网关后在站址配置补流地址。</p>
            <p v-else-if="tools.videoFusionOn && videoSimulated" class="rt-tool-hint" data-testid="video-calibration-status">投影源为演示回放，画面不是本站实时监控；位置按示意贴面处理。</p>
            <p v-else-if="tools.videoFusionOn && videoCalibrated" class="rt-tool-hint" data-testid="video-calibration-status">已四角标定，贴面按现场控制点配准。</p>
            <p v-else-if="tools.videoFusionOn" class="rt-tool-hint" data-testid="video-calibration-status">视频投影位置未标定，当前为示意贴面。</p>
            <p class="rt-tool-hint" data-testid="base-layer-status">实景底板：{{ baseLayerText }}</p>
            <div class="rt-tool-row">
                <label class="rt-tool-slider">底板
                    <select :value="baseLayerSelected" data-testid="base-layer-select" aria-label="选择实景底板" @change="$emit('select-base-layer', $event.target.value)">
                        <option value="">程序化示意地形</option>
                        <option v-for="option in baseLayerOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
                    </select>
                </label>
                <span v-if="baseLayerSimulated" class="rt-small-badge" data-tone="warn">合成资产</span>
            </div>
            <p class="rt-tool-hint" data-testid="dem-status">DEM 高程：{{ demText }}</p>
            <details class="rt-tool-sub" data-testid="model-registry">
                <summary>模型与数据来源（{{ modelList.length }}）</summary>
                <ul>
                    <li v-for="model in modelList" :key="model.id" :data-status="model.status">
                        <span>{{ model.name }}</span>
                        <em>{{ model.engine }} · {{ statusLabel(model.status) }}</em>
                    </li>
                </ul>
                <p>{{ modelNote }}</p>
            </details>
            <details class="rt-tool-sub" data-testid="standards-info">
                <summary>标准与坐标系</summary>
                <p>{{ coordinateText }}</p>
                <ul>
                    <li v-for="item in standards" :key="item.code"><b>{{ item.code }}</b> {{ item.name }}：{{ item.our_state }}</li>
                </ul>
                <p v-if="assetCount">资产台账 {{ assetCount }} 项<template v-if="overdueCount"> · {{ overdueCount }} 项到期未检</template>；资产表只有文字位置，暂不上图。</p>
                <p v-else>资产台账暂无记录。</p>
            </details>
        </div>
    </details>
</template>

<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
    tools: { type: Object, required: true },
    measure: { type: Object, default: null },
    elevation: { type: Number, default: null },
    videoUrl: { type: String, default: '' },
    videoCalibrated: { type: Boolean, default: false },
    videoSimulated: { type: Boolean, default: false },
    baseLayer: { type: Object, default: null },
    baseLayerOptions: { type: Array, default: () => [] },
    baseLayerSelected: { type: String, default: '' },
    dem: { type: Object, default: null },
    models: { type: Object, default: null },
    metadata: { type: Object, default: null },
    assets: { type: Array, default: () => [] },
    inundationPlaying: { type: Boolean, default: false },
})
const emit = defineEmits(['update:tools', 'clear-measure', 'play-inundation', 'select-base-layer'])
const open = ref(false)

const activeCount = computed(() => ['sliceOn', 'measureOn', 'elevationOn', 'inundationOn', 'seepageOn', 'flowOn', 'videoFusionOn', 'trackOn']
    .filter((key) => props.tools[key]).length)
const baseLayerSimulated = computed(() => Boolean(props.baseLayer?.simulated))
const baseLayerText = computed(() => {
    if (!props.baseLayer) return '未检测'
    if (props.baseLayer.loaded) {
        const kind = props.baseLayer.kind === '3d-tiles'
            ? '3D Tiles'
            : props.baseLayer.kind === '3dgs'
                ? '3DGS'
                : 'GLB'
        const tiles = Number.isFinite(props.baseLayer.tiles) ? ` · ${props.baseLayer.tiles} 块瓦片` : ''
        const splats = Number.isFinite(props.baseLayer.splats) ? ` · ${Math.round(props.baseLayer.splats / 1000)}k 高斯点` : ''
        const failed = props.baseLayer.failed ? ` · ${props.baseLayer.failed} 块失败` : ''
        const tag = props.baseLayer.simulated ? '（合成资产，非现场实景）' : ''
        return `已加载 ${kind}${tag} · ${props.baseLayer.label || ''}${tiles}${splats}${failed}`.trim()
    }
    return props.baseLayer.reason || '未配置，当前为示意地形'
})
const demText = computed(() => {
    if (!props.dem) return '未检测'
    if (props.dem.loaded) {
        return `${props.dem.label || 'DEM 底板'} · 高程 ${props.dem.minElevation}~${props.dem.maxElevation} m`
    }
    return props.dem.reason || '未配置，当前为程序化示意地形'
})
const modelList = computed(() => (Array.isArray(props.models?.models) ? props.models.models : []))
const modelNote = computed(() => props.models?.note || '模型清单只描述场景内实际参与计算的模型，未配置的照实标注。')
const standards = computed(() => (Array.isArray(props.metadata?.standards) ? props.metadata.standards : []))
const coordinateText = computed(() => {
    const coordinate = props.metadata?.coordinate
    if (!coordinate) return '坐标系：未返回'
    return `${coordinate.input_crs} → ${coordinate.transform}；${coordinate.note}`
})
const assetCount = computed(() => props.assets.length)
const overdueCount = computed(() => props.assets.filter((asset) => asset.check_overdue).length)
const STATUS_LABEL = { ready: '可用', calibrated: '已率定', manual: '人工参数', unconfigured: '未配置', 'no-data': '无数据' }
function statusLabel(status) {
    return STATUS_LABEL[status] || status || '未知'
}

function set(key, value) {
    emit('update:tools', { ...props.tools, [key]: value })
}
</script>
