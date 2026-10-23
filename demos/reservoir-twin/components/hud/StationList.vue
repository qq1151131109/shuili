<template>
    <aside class="rt-stations">
        <div class="rt-panel-head">
            <div>
                <div class="rt-panel-title">监测站点</div>
                <div class="rt-panel-sub">MONITORING · {{ stations.length }} 个测点</div>
            </div>
            <span class="rt-live"><i />1s</span>
        </div>

        <div class="rt-station-list">
            <button
                v-for="station in stations"
                :key="station.id"
                type="button"
                class="rt-station"
                :class="{ 'is-active': selectedId === station.id }"
                :data-tone="station.tone"
                @click="$emit('select', station.id)"
            >
                <span class="rt-station-dot" />
                <span class="rt-station-meta">
                    <b>{{ station.name }}</b>
                    <i>{{ station.code }}</i>
                </span>
                <span class="rt-station-value">
                    {{ station.text }}<em>{{ station.unit }}</em>
                </span>
            </button>
        </div>

        <div class="rt-panel-foot">
            <span class="rt-foot-dot" />数据心跳 1 s · 模拟数据源
        </div>
    </aside>
</template>

<script setup>
defineProps({
    stations: { type: Array, default: () => [] },
    selectedId: { type: String, default: '' },
})
defineEmits(['select'])
</script>

<style scoped>
.rt-stations {
    position: absolute;
    top: 92px;
    left: 16px;
    width: 268px;
    max-height: calc(100vh - 320px);
    min-height: 268px;
    display: flex;
    flex-direction: column;
    border-radius: 16px;
    border: 1px solid rgba(95, 227, 255, 0.16);
    background: linear-gradient(180deg, rgba(5, 20, 30, 0.82), rgba(5, 18, 27, 0.62));
    backdrop-filter: blur(14px);
    box-shadow: 0 14px 36px rgba(0, 0, 0, 0.3);
    color: #dff5ff;
    overflow: hidden;
    z-index: 9;
}
.rt-panel-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    padding: 14px 16px 10px;
    border-bottom: 1px solid rgba(95, 227, 255, 0.1);
}
.rt-panel-title {
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 1px;
}
.rt-panel-sub {
    margin-top: 4px;
    font-size: 9px;
    letter-spacing: 1.4px;
    color: rgba(150, 205, 224, 0.58);
}
.rt-live {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 10px;
    font-family: 'SF Mono', Menlo, monospace;
    color: #6fe3b4;
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid rgba(111, 227, 180, 0.28);
    background: rgba(12, 48, 36, 0.4);
}
.rt-live i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #6fe3b4;
    animation: rt-pulse 1.4s ease-in-out infinite;
}
.rt-station-list {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
}
.rt-station-list::-webkit-scrollbar {
    width: 4px;
}
.rt-station-list::-webkit-scrollbar-thumb {
    background: rgba(95, 227, 255, 0.24);
    border-radius: 2px;
}
.rt-station {
    position: relative;
    width: 100%;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 10px;
    margin-bottom: 4px;
    border-radius: 11px;
    border: 1px solid transparent;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: all 0.16s ease;
}
.rt-station:hover {
    background: rgba(95, 227, 255, 0.07);
    border-color: rgba(95, 227, 255, 0.14);
}
.rt-station.is-active {
    background: linear-gradient(90deg, rgba(95, 227, 255, 0.16), rgba(95, 227, 255, 0.04));
    border-color: rgba(95, 227, 255, 0.38);
    box-shadow: inset 2px 0 0 #5fe3ff;
}
.rt-station-dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #5fe3ff;
    box-shadow: 0 0 8px rgba(95, 227, 255, 0.8);
}
.rt-station[data-tone='warn'] .rt-station-dot {
    background: #ffb454;
    box-shadow: 0 0 8px rgba(255, 180, 84, 0.8);
}
.rt-station[data-tone='danger'] .rt-station-dot {
    background: #ff5f5f;
    box-shadow: 0 0 10px rgba(255, 95, 95, 0.9);
    animation: rt-pulse 0.9s ease-in-out infinite;
}
.rt-station-meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}
.rt-station-meta b {
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.4px;
    color: #dcf3ff;
    white-space: nowrap;
}
.rt-station-meta i {
    font-style: normal;
    font-size: 9px;
    font-family: 'SF Mono', Menlo, monospace;
    letter-spacing: 0.3px;
    color: rgba(145, 196, 215, 0.6);
}
.rt-station-value {
    margin-left: auto;
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 13px;
    font-weight: 600;
    color: #a9ecff;
    white-space: nowrap;
}
.rt-station[data-tone='warn'] .rt-station-value {
    color: #ffc579;
}
.rt-station[data-tone='danger'] .rt-station-value {
    color: #ff9a9a;
}
.rt-station-value em {
    font-style: normal;
    font-size: 9px;
    font-weight: 400;
    margin-left: 3px;
    color: rgba(160, 210, 228, 0.6);
}
.rt-panel-foot {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 9px 16px;
    border-top: 1px solid rgba(95, 227, 255, 0.1);
    font-size: 10px;
    letter-spacing: 0.4px;
    color: rgba(150, 205, 224, 0.6);
}
.rt-foot-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #6fe3b4;
    box-shadow: 0 0 7px #6fe3b4;
}
@keyframes rt-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.3; }
}
</style>
