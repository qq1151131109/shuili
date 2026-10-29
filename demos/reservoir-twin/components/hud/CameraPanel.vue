<template>
    <aside class="rt-camera rt-panel" data-testid="camera-panel" aria-labelledby="rt-camera-title">
        <div class="rt-panel-head">
            <div><h2 id="rt-camera-title">现场视频</h2><p>真实视频接入口 · 点击后才加载源</p></div>
            <span class="rt-small-badge">{{ configuredCount ? `${configuredCount} 路待打开` : '未接入' }}</span>
        </div>
        <div class="rt-camera-body">
            <label v-if="cameras.length" class="rt-camera-picker">摄像机
                <select v-model="selectedIndex" data-testid="camera-select" aria-label="选择摄像机">
                    <option v-for="(camera, index) in cameras" :key="camera.id || index" :value="index">{{ camera.label || `摄像机 ${index + 1}` }}</option>
                </select>
            </label>
            <p class="rt-camera-state" data-testid="camera-status">{{ cameraInfo.message }}</p>
            <p v-if="selectedCamera?.simulated" class="rt-camera-sim" data-testid="camera-simulated">模拟/回放源 · {{ selectedCamera.simulatedNote || '不是本站实时监控画面' }}</p>
            <p class="rt-camera-source">流来源：{{ selectedCamera?.sourceLabel || '未配置' }}</p>
            <p v-if="selectedCamera?.observedAt" class="rt-camera-source">采集时间：{{ selectedCamera.observedAt }}</p>
            <button type="button" class="rt-btn" data-testid="open-camera" @click="openCamera">{{ cameraInfo.url ? '打开视频' : '查看接入说明' }}</button>

            <section v-if="channels.length" class="rt-video-wall" data-testid="video-wall" aria-label="视频通道墙">
                <h3>视频通道 · {{ channels.length }} 路</h3>
                <div class="rt-video-wall-grid">
                    <button v-for="channel in channels" :key="channel.id" type="button" class="rt-video-tile" :data-status="channel.status" :title="channel.detail" @click="openChannel(channel)">
                        <span class="rt-video-tile-name">{{ channel.name }}</span>
                        <span class="rt-video-tile-status">{{ channelLabel(channel) }}</span>
                    </button>
                </div>
                <p v-if="channelNotice" class="rt-camera-state" role="status">{{ channelNotice }}</p>
                <p class="rt-camera-note">视频通道只表示台账与在线状态；未配置流地址的通道显示“未接入”，不播放替代画面。</p>
            </section>

            <section class="rt-gauge-compare" data-testid="gauge-compare" aria-label="视频水尺与传感器对照">
                <h3>视频水尺对照</h3>
                <p v-if="!gaugeRows.length" class="rt-camera-note">该水库尚未配置视频水尺标定；接入后这里显示视频读数与传感器读数的差值。</p>
                <table v-else>
                    <thead><tr><th>测站</th><th>视频</th><th>传感器</th><th>差值</th></tr></thead>
                    <tbody>
                        <tr v-for="row in gaugeRows" :key="row.stationId" :data-testid="`gauge-row-${row.stationId}`">
                            <td>
                                <b>{{ row.name }}</b>
                                <small>{{ row.badge }}</small>
                            </td>
                            <td>{{ formatLevel(row.videoValue, row.unit) }}</td>
                            <td>{{ formatLevel(row.sensorValue, row.unit) }}<small v-if="row.sensorName">{{ row.sensorName }}</small></td>
                            <td :data-tone="row.tone">{{ row.diffText }}</td>
                        </tr>
                    </tbody>
                </table>
                <p class="rt-camera-note">{{ gaugeNote }}</p>
            </section>

            <p class="rt-camera-note">场景水尺为示意读尺，与真实视频相互独立。</p>
        </div>
        <dialog ref="dialogElement" class="rt-camera-dialog" data-testid="camera-dialog" aria-labelledby="rt-camera-dialog-title" @cancel.prevent="closeCamera" @close="stopVideo">
            <div class="rt-camera-dialog-head">
                <h2 id="rt-camera-dialog-title">{{ selectedCamera?.label || '现场视频接入说明' }}</h2>
                <button type="button" class="rt-btn rt-close" data-testid="close-camera" aria-label="关闭视频" @click="closeCamera">×</button>
            </div>
            <template v-if="isOpen">
                <video v-if="cameraInfo.url" ref="videoElement" class="rt-camera-video" controls playsinline preload="none" muted aria-label="现场视频，使用播放控件手动播放" @error="onVideoError" />
                <p v-if="selectedCamera?.simulated" class="rt-camera-sim" data-testid="camera-dialog-simulated">模拟/回放源 · {{ selectedCamera.simulatedNote || '不是本站实时监控画面' }}；仅用于验证播放、投影与识别链路。</p>
                <p class="rt-camera-message" role="status">{{ playbackMessage }}</p>
                <p class="rt-camera-source">流来源：{{ selectedCamera?.sourceLabel || '未配置' }}</p>
                <p v-if="selectedCamera?.observedAt" class="rt-camera-source">采集时间：{{ selectedCamera.observedAt }}</p>
                <p class="rt-camera-note">MP4 / WebM 使用浏览器原生播放器；HLS 需要浏览器原生支持（如 Safari）。RTSP 不能直接播放，需网关转为浏览器支持的 HLS / WebRTC；本入口不含 WebRTC 信令播放器。</p>
            </template>
        </dialog>
    </aside>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

// SITE_CONFIG.cameras: { id, label, url, type, sourceLabel, observedAt? }[].
// observedAt must be supplied by real capture metadata; never generate a local clock.
const props = defineProps({
    cameras: { type: Array, default: () => [] },
    // 视频水尺对照：由页面把 context.video_gauge 与传感器读数对齐后传入。
    gaugeRows: { type: Array, default: () => [] },
    // 平台视频通道台账：只有状态，没有流地址时不许播放替代画面。
    channels: { type: Array, default: () => [] },
})
const channelNotice = ref('')

function channelLabel(channel) {
    // 台账状态是通道自己的；能不能出画面取决于有没有匹配到已配置（含回放）的摄像机。
    const camera = props.cameras.find((item) => item.id && channel?.code && String(item.id) === String(channel.code))
    if (camera?.url) return camera.simulated ? '演示回放' : '可播放'
    const map = { online: '在线 · 未配流', offline: '离线', frozen: '冻结', not_configured: '未接入' }
    return map[channel?.status] || channel?.status || '未接入'
}
function formatLevel(value, unit) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
    return `${Number(value).toFixed(2)} ${unit || ''}`.trim()
}
const gaugeNote = computed(() => {
    if (!props.gaugeRows.length) return '未配置视频水尺时，不显示对照读数，也不使用模拟值补位。'
    if (props.gaugeRows.some((row) => row.isSample)) {
        return '含离线样例读数：样例只用于演示识别链路，不代表现场水位，也不写入监测主链。'
    }
    return '视频读数仅在标定已配置/已比测时换算为水位；差值只供人工对照，不写入监测主链。'
})

function openChannel(channel) {
    const index = props.cameras.findIndex(
        (camera) => camera.id && channel?.code && String(camera.id) === String(channel.code),
    )
    if (index >= 0) {
        selectedIndex.value = index
        channelNotice.value = ''
        openCamera()
        return
    }
    channelNotice.value = `通道「${channel?.name || '未命名'}」未配置视频流地址，无法播放；请在站址配置中补充网关地址。`
}
const selectedIndex = ref(0)
const selectedCamera = computed(() => props.cameras[selectedIndex.value] || null)
const dialogElement = ref(null)
const videoElement = ref(null)
const isOpen = ref(false)
const playbackMessage = ref('')
let openNonce = 0

function inspectCamera(camera) {
    const raw = typeof camera?.url === 'string' ? camera.url.trim() : ''
    if (!raw) return { url: '', message: '未接入真实视频 · 尚未配置视频源' }
    if (/^rtsps?:/i.test(raw)) return { url: '', message: 'RTSP 不能由浏览器直接播放，请配置网关转换后的 HLS / WebRTC 接入。' }
    // 同源相对地址（如 /video-gauge/demo-camera.mp4）要按当前页面解析，才算合法可播地址。
    let url
    try {
        url = new URL(raw, typeof location !== 'undefined' ? location.href : undefined)
    } catch {
        return { url: '', message: '视频地址无效，请配置完整的 HTTP(S) 浏览器地址。' }
    }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return { url: '', message: '仅支持无内嵌账号密码的 HTTP(S) 视频地址。' }
    if (typeof location !== 'undefined' && location.protocol === 'https:' && url.protocol === 'http:') return { url: '', message: '当前页面使用 HTTPS，视频源也需提供 HTTPS 地址。' }
    const declared = String(camera.type || '').toLowerCase().split(';')[0].trim()
    const types = { mp4: 'video/mp4', 'video/mp4': 'video/mp4', webm: 'video/webm', 'video/webm': 'video/webm', hls: 'application/vnd.apple.mpegurl', m3u8: 'application/vnd.apple.mpegurl', 'application/vnd.apple.mpegurl': 'application/vnd.apple.mpegurl', 'application/x-mpegurl': 'application/vnd.apple.mpegurl' }
    const extension = url.pathname.match(/\.(mp4|webm|m3u8)$/i)?.[1]?.toLowerCase()
    const format = declared || extension
    const mime = Object.hasOwn(types, format) ? types[format] : ''
    if (!mime) return { url: '', message: declared === 'rtsp' ? 'RTSP 不能直接播放，请先通过网关转换。' : '视频类型未支持，请明确配置 mp4、webm 或 hls；WebRTC 需要专用播放器。' }
    return { url: url.href, mime, message: '视频源已配置 · 尚未打开，未验证连通性' }
}
const cameraInfo = computed(() => inspectCamera(selectedCamera.value))
const configuredCount = computed(() => props.cameras.filter((camera) => inspectCamera(camera).url).length)

function stopVideo() {
    const video = videoElement.value
    if (!video) return
    video.pause()
    video.removeAttribute('src')
    video.load()
}
function closeCamera() {
    openNonce += 1
    stopVideo()
    isOpen.value = false
    dialogElement.value?.close()
}
async function openCamera() {
    const nonce = ++openNonce
    isOpen.value = true
    playbackMessage.value = cameraInfo.value.message
    await nextTick()
    if (nonce !== openNonce) return
    const dialog = dialogElement.value
    if (!dialog?.open) dialog?.showModal()
    const video = videoElement.value
    const info = cameraInfo.value
    if (!video || !info.url) return
    if (!video.canPlayType(info.mime)) {
        playbackMessage.value = info.mime === 'application/vnd.apple.mpegurl'
            ? '当前浏览器不支持原生 HLS。请使用 Safari，或由网关提供兼容的视频格式 / WebRTC 专用播放器。'
            : '当前浏览器不支持此视频格式或编码，请由网关提供兼容的 MP4 / WebM。'
        return
    }
    // Only this explicit user action may attach a source. No autoplay or fake feed.
    video.muted = true
    video.src = info.url
    playbackMessage.value = '已打开视频源 · 请手动播放；是否可用取决于源服务与浏览器编码支持。默认静音。'
}
function onVideoError() {
    playbackMessage.value = '视频未能播放，请检查源服务、访问权限、跨域策略及编码兼容性。未使用任何替代演示视频。'
}
// 平台上下文每 10 秒刷新会生成新的 cameras 数组；只比较来源签名，
// 否则每次轮询都会把正在看的视频关掉。
watch(
    () => props.cameras.map((camera) => `${camera.id}|${camera.url}|${camera.simulated ? 1 : 0}`).join('~'),
    () => {
        closeCamera()
        if (selectedIndex.value >= props.cameras.length) selectedIndex.value = 0
    },
)
watch(selectedIndex, closeCamera)
onBeforeUnmount(closeCamera)
</script>
