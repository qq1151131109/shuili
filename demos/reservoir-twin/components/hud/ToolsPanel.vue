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
            <p v-else-if="tools.videoFusionOn" class="rt-tool-hint">视频投影位置需现场标定，当前为示意贴面。</p>
            <p class="rt-tool-hint" data-testid="base-layer-status">实景底板：{{ baseLayerText }}</p>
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
    baseLayer: { type: Object, default: null },
    inundationPlaying: { type: Boolean, default: false },
})
const emit = defineEmits(['update:tools', 'clear-measure', 'play-inundation'])
const open = ref(false)

const activeCount = computed(() => ['sliceOn', 'measureOn', 'elevationOn', 'inundationOn', 'seepageOn', 'flowOn', 'videoFusionOn', 'trackOn']
    .filter((key) => props.tools[key]).length)
const baseLayerText = computed(() => {
    if (!props.baseLayer) return '未检测'
    if (props.baseLayer.loaded) return `已加载 ${props.baseLayer.label || ''}`.trim()
    return props.baseLayer.reason || '未配置，当前为示意地形'
})

function set(key, value) {
    emit('update:tools', { ...props.tools, [key]: value })
}
</script>
