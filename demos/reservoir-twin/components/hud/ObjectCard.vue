<template>
    <section v-if="object" class="rt-panel rt-object" data-testid="object-card" aria-labelledby="rt-object-title">
        <div class="rt-panel-head">
            <div>
                <h2 id="rt-object-title">{{ kindLabel }}</h2>
                <p>业务对象 · 三维位置按站址配准示意</p>
            </div>
            <button type="button" class="rt-btn" aria-label="关闭业务对象" @click="$emit('close')">关闭</button>
        </div>
        <div class="rt-object-body">
            <strong>{{ object.name }}</strong>
            <p class="rt-object-detail">{{ object.detail }}</p>
            <dl>
                <div><dt>编号</dt><dd>{{ object.code || '—' }}</dd></div>
                <div><dt>状态</dt><dd :data-tone="object.tone">{{ statusLabel }}</dd></div>
                <div v-if="object.risk_level"><dt>风险等级</dt><dd>{{ object.risk_level }}</dd></div>
                <div v-if="object.last_at"><dt>最近巡检</dt><dd>{{ formatTime(object.last_at) }} · {{ object.last_by || '未记录' }}</dd></div>
                <div v-if="object.last_status"><dt>巡检结果</dt><dd>{{ object.last_status }}</dd></div>
                <div><dt>坐标</dt><dd>{{ coords }}</dd></div>
            </dl>
            <p class="rt-object-note">对象来自平台台账，坐标经站址配准后落到示意场景；不代表现场测绘位置。</p>
        </div>
    </section>
</template>

<script setup>
import { computed } from 'vue'
import { objectKindLabel } from '../../common/geo.js'

const props = defineProps({
    object: { type: Object, default: null },
})
defineEmits(['close'])

const kindLabel = computed(() => objectKindLabel(props.object?.kind))
const timeFormatter = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
function formatTime(value) {
    const stamp = new Date(value)
    return Number.isNaN(stamp.getTime()) ? String(value) : timeFormatter.format(stamp)
}
const coords = computed(() => {
    const lon = Number(props.object?.lon)
    const lat = Number(props.object?.lat)
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return '无坐标'
    return `${lon.toFixed(5)}, ${lat.toFixed(5)}`
})
const statusLabel = computed(() => {
    const item = props.object
    if (!item) return '—'
    const map = {
        inspection: { normal: '正常', inactive: '停用' },
        risk: { open: '未闭环', closed: '已闭环', monitoring: '监控中' },
        dike: { normal: '正常', watch: '关注', abnormal: '异常' },
        video: { online: '在线', offline: '离线', frozen: '冻结', not_configured: '未配置' },
    }
    return map[item.kind]?.[item.status] || item.status || '—'
})
</script>

<style scoped>
.rt-object { padding: 12px 14px; }
.rt-object-body strong { display: block; font-size: 15px; color: #e8f8ff; }
.rt-object-detail { margin: 3px 0 9px; font-size: 10px; color: #a3b6bb; }
.rt-object dl { display: grid; gap: 5px; margin: 0; font-size: 10px; }
.rt-object dl > div { display: flex; justify-content: space-between; gap: 8px; }
.rt-object dt { color: #7e9199; }
.rt-object dd { margin: 0; color: #cfe3ea; font-variant-numeric: tabular-nums; text-align: right; }
.rt-object dd[data-tone='warn'] { color: #ffb454; }
.rt-object dd[data-tone='danger'] { color: #ff8787; }
.rt-object-note { margin: 9px 0 0; font-size: 9px; color: #6f838a; line-height: 1.5; }
</style>
