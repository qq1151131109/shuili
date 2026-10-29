<template>
    <details class="rt-panel rt-dispatch" data-testid="dispatch-panel" :open="open" @toggle="open = $event.target.open">
        <summary class="rt-panel-head">
            <div>
                <h2>调度预演</h2>
                <p>{{ dispatch?.plan?.title || '暂无已批准调度方案' }}</p>
            </div>
            <span class="rt-small-badge" :data-tone="rehearsal?.active ? 'warn' : 'normal'">{{ statusText }}</span>
        </summary>
        <div class="rt-dispatch-body">
            <dl>
                <div><dt>当前水位 / 开度</dt><dd>{{ levelText }}</dd></div>
                <div v-if="dispatch?.order"><dt>在途指令</dt><dd>{{ dispatch.order.order_no }} · {{ orderStatus }}</dd></div>
                <div v-if="dispatch?.order?.target_opening_pct != null"><dt>指令目标开度</dt><dd>{{ dispatch.order.target_opening_pct }} %</dd></div>
                <div v-if="dispatch?.order?.target_level != null"><dt>指令目标水位</dt><dd>{{ dispatch.order.target_level }} m</dd></div>
                <div v-if="dispatch?.plan?.flood_limit_level != null"><dt>方案汛限</dt><dd>{{ dispatch.plan.flood_limit_level }} m</dd></div>
            </dl>
            <p v-if="displayGate != null" class="rt-dispatch-progress" data-testid="rehearsal-progress">
                {{ rehearsal?.active ? '推演中' : '推演结果' }}：水位 {{ displayLevel }} m · 开度 {{ displayGate }} % · {{ progressText }}
            </p>
            <div class="rt-dispatch-actions">
                <button type="button" class="rt-btn" data-testid="rehearse-dispatch" :disabled="!canRehearse || rehearsal?.active" @click="$emit('rehearse')">回放推演</button>
                <button type="button" class="rt-btn" data-testid="stop-rehearsal" :disabled="!rehearsal?.active" @click="$emit('stop')">停止</button>
            </div>
            <p class="rt-dispatch-note">{{ dispatch?.note || '平台不自动生成指令、不自动执行闸门；实际调度以有权单位的指令为准。' }}</p>
        </div>
    </details>
</template>

<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
    dispatch: { type: Object, default: null },
    level: { type: Number, default: null },
    gate: { type: Number, default: null },
    rehearsal: { type: Object, default: null },
})
defineEmits(['rehearse', 'stop'])
const open = ref(false)

const ORDER_STATUS = { issued: '已下达', acknowledged: '已回令', closed: '已关闭', draft: '拟令', cancelled: '已取消' }
const orderStatus = computed(() => ORDER_STATUS[props.dispatch?.order?.status] || props.dispatch?.order?.status || '—')
const canRehearse = computed(() => Boolean(props.dispatch?.order?.target_opening_pct != null))
const statusText = computed(() => {
    if (props.rehearsal?.active) return '推演中'
    if (props.rehearsal?.done) return '推演结束'
    return props.dispatch?.order ? '有在途指令' : '仅方案回放'
})
const levelText = computed(() => {
    const level = props.level == null ? '—' : `${Number(props.level).toFixed(2)} m`
    const gate = props.gate == null ? '—' : `${Number(props.gate).toFixed(0)} %`
    return `${level} / ${gate}`
})
const displayLevel = computed(() => Number(props.rehearsal?.level ?? props.level ?? 0).toFixed(2))
const displayGate = computed(() => {
    const value = props.rehearsal?.gate ?? props.gate
    return value == null ? null : Number(value).toFixed(0)
})
const progressText = computed(() => {
    if (props.rehearsal?.active) return `已推演 ${Math.round((props.rehearsal.progress || 0) * 100)}%`
    if (props.rehearsal?.done) return '到达目标或推演时长结束'
    return '尚未推演'
})
</script>
