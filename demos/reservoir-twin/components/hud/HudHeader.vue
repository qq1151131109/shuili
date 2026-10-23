<template>
    <header class="rt-header">
        <div class="rt-brand">
            <div class="rt-logo">水</div>
            <div class="rt-brand-text">
                <div class="rt-title">青山水库<span>数字孪生 Lite</span></div>
                <div class="rt-subtitle">QINGSHAN RESERVOIR · 监测与调度推演</div>
            </div>
        </div>

        <div class="rt-status" :data-tone="status.tone">
            <span class="rt-status-dot" />
            <span class="rt-status-label">{{ status.label }}</span>
            <em>库水位 {{ level.toFixed(2) }} m</em>
        </div>

        <div class="rt-actions">
            <button type="button" class="rt-btn" :class="{ 'is-active': cruise }" @click="$emit('toggle-cruise')">
                <span class="rt-btn-icon">◈</span>领导模式
            </button>
            <button type="button" class="rt-btn" @click="$emit('reset-view')">
                <span class="rt-btn-icon">⟲</span>复位视角
            </button>
            <span class="rt-clock">{{ clock }}</span>
        </div>
    </header>
</template>

<script setup>
defineProps({
    clock: { type: String, default: '' },
    level: { type: Number, default: 0 },
    status: { type: Object, default: () => ({ label: '正常', tone: 'normal' }) },
    cruise: { type: Boolean, default: false },
})
defineEmits(['toggle-cruise', 'reset-view'])
</script>

<style scoped>
.rt-header {
    position: absolute;
    top: 14px;
    left: 16px;
    right: 16px;
    height: 64px;
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 0 20px;
    border-radius: 16px;
    border: 1px solid rgba(95, 227, 255, 0.16);
    background: linear-gradient(180deg, rgba(5, 20, 30, 0.82), rgba(5, 18, 27, 0.55));
    backdrop-filter: blur(14px);
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.32);
    color: #dff5ff;
    z-index: 10;
}
.rt-brand {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 230px;
}
.rt-logo {
    width: 38px;
    height: 38px;
    border-radius: 11px;
    display: grid;
    place-items: center;
    font-size: 19px;
    font-weight: 700;
    color: #04222b;
    background: linear-gradient(135deg, #7ff0ff, #2ba7c9);
    box-shadow: 0 0 18px rgba(95, 227, 255, 0.45);
}
.rt-title {
    font-size: 18px;
    font-weight: 700;
    letter-spacing: 0.5px;
    display: flex;
    align-items: baseline;
    gap: 8px;
}
.rt-title span {
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 1.6px;
    color: #6fd9f2;
    text-transform: uppercase;
}
.rt-subtitle {
    margin-top: 3px;
    font-size: 9px;
    letter-spacing: 1.7px;
    color: rgba(150, 205, 224, 0.62);
}
.rt-status {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 8px 14px;
    border-radius: 999px;
    border: 1px solid rgba(95, 227, 255, 0.2);
    background: rgba(8, 32, 44, 0.55);
    font-size: 12px;
    letter-spacing: 0.4px;
}
.rt-status-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #5fe3ff;
    box-shadow: 0 0 10px currentColor;
}
.rt-status em {
    font-style: normal;
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 12px;
    color: rgba(180, 230, 245, 0.78);
    padding-left: 8px;
    border-left: 1px solid rgba(95, 227, 255, 0.18);
}
.rt-status[data-tone='warn'] {
    border-color: rgba(255, 180, 84, 0.4);
    background: rgba(58, 36, 8, 0.5);
    color: #ffc579;
}
.rt-status[data-tone='warn'] .rt-status-dot {
    background: #ffb454;
    color: #ffb454;
}
.rt-status[data-tone='danger'] {
    border-color: rgba(255, 95, 95, 0.5);
    background: rgba(60, 10, 10, 0.55);
    color: #ff8f8f;
}
.rt-status[data-tone='danger'] .rt-status-dot {
    background: #ff5f5f;
    color: #ff5f5f;
    animation: rt-blink 0.9s ease-in-out infinite;
}
.rt-actions {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 10px;
}
.rt-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 14px;
    border-radius: 999px;
    border: 1px solid rgba(95, 227, 255, 0.28);
    background: rgba(10, 38, 52, 0.55);
    color: #bdeeff;
    font-size: 12px;
    letter-spacing: 0.6px;
    cursor: pointer;
    transition: all 0.18s ease;
}
.rt-btn:hover {
    border-color: rgba(95, 227, 255, 0.7);
    box-shadow: 0 0 16px rgba(95, 227, 255, 0.25);
    transform: translateY(-1px);
}
.rt-btn.is-active {
    background: linear-gradient(135deg, rgba(95, 227, 255, 0.9), rgba(43, 167, 201, 0.9));
    border-color: transparent;
    color: #04222b;
    font-weight: 600;
}
.rt-btn-icon {
    font-size: 11px;
    opacity: 0.9;
}
.rt-clock {
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 12px;
    color: rgba(160, 210, 228, 0.75);
    letter-spacing: 1px;
    padding-left: 14px;
    border-left: 1px solid rgba(95, 227, 255, 0.16);
}
@keyframes rt-blink {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
}
</style>
