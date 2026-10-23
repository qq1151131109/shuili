<template>
    <transition name="rt-alarm">
        <div v-if="tone !== 'normal'" class="rt-alarm" :data-tone="tone">
            <span class="rt-alarm-icon">{{ tone === 'danger' ? '⚠' : '!' }}</span>
            <div class="rt-alarm-text">
                <b>{{ tone === 'danger' ? '红色预警' : '超汛限预警' }}</b>
                <span>库水位 {{ level.toFixed(2) }} m，超汛限 {{ over.toFixed(2) }} m{{ tone === 'danger' ? '，请立即按调度方案开闸泄流' : '，建议加强值守并按需开闸' }}</span>
            </div>
            <span class="rt-alarm-time">{{ clock }}</span>
        </div>
    </transition>
</template>

<script setup>
import { computed } from 'vue'

const props = defineProps({
    level: { type: Number, default: 0 },
    limit: { type: Number, default: 185 },
    tone: { type: String, default: 'normal' },
    clock: { type: String, default: '' },
})
const over = computed(() => Math.max(0, props.level - props.limit))
</script>

<style scoped>
.rt-alarm {
    position: absolute;
    top: 88px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 380px;
    max-width: 640px;
    padding: 10px 16px;
    border-radius: 12px;
    border: 1px solid rgba(255, 180, 84, 0.5);
    background: linear-gradient(90deg, rgba(66, 38, 6, 0.92), rgba(44, 26, 6, 0.86));
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35), 0 0 24px rgba(255, 180, 84, 0.16);
    color: #ffd9a3;
    z-index: 11;
}
.rt-alarm[data-tone='danger'] {
    border-color: rgba(255, 95, 95, 0.6);
    background: linear-gradient(90deg, rgba(74, 12, 12, 0.94), rgba(48, 8, 8, 0.9));
    color: #ffc0c0;
    animation: rt-alarm-pulse 1.6s ease-in-out infinite;
}
.rt-alarm-icon {
    flex: none;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 13px;
    font-weight: 700;
    background: rgba(255, 180, 84, 0.18);
    border: 1px solid rgba(255, 180, 84, 0.5);
    color: #ffce85;
}
.rt-alarm[data-tone='danger'] .rt-alarm-icon {
    background: rgba(255, 95, 95, 0.2);
    border-color: rgba(255, 95, 95, 0.55);
    color: #ff9a9a;
}
.rt-alarm-text {
    display: flex;
    align-items: baseline;
    gap: 10px;
    font-size: 11px;
    line-height: 1.4;
}
.rt-alarm-text b {
    font-size: 12px;
    letter-spacing: 0.8px;
    white-space: nowrap;
}
.rt-alarm-time {
    margin-left: auto;
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 9px;
    letter-spacing: 0.5px;
    opacity: 0.6;
    white-space: nowrap;
}
.rt-alarm-enter-active,
.rt-alarm-leave-active {
    transition: opacity 0.3s ease, transform 0.3s ease;
}
.rt-alarm-enter-from,
.rt-alarm-leave-to {
    opacity: 0;
    transform: translate(-50%, -8px);
}
@keyframes rt-alarm-pulse {
    0%, 100% { box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35), 0 0 22px rgba(255, 95, 95, 0.2); }
    50% { box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35), 0 0 34px rgba(255, 95, 95, 0.42); }
}
</style>
