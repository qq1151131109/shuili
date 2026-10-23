<template>
    <section class="rt-scenario">
        <div class="rt-scenario-head">
            <div class="rt-scenario-title">
                情景推演
                <span class="rt-chip" :class="{ 'is-live': !dirty }">{{ dirty ? '情景推演中 · 非实时' : '跟随实时水位' }}</span>
            </div>
            <button type="button" class="rt-reset" @click="$emit('reset')">恢复实时</button>
        </div>

        <div class="rt-controls">
            <label class="rt-control">
                <span class="rt-control-label">
                    库水位设定
                    <b>{{ scenario.levelTarget.toFixed(1) }} <i>m</i></b>
                </span>
                <input
                    type="range"
                    :value="scenario.levelTarget"
                    min="168"
                    max="190"
                    step="0.1"
                    @input="$emit('update', 'levelTarget', Number($event.target.value))"
                />
                <span class="rt-control-hint">死水位 168 · 正常 183.5 · 汛限 185</span>
            </label>

            <label class="rt-control">
                <span class="rt-control-label">
                    闸门开度
                    <b>{{ scenario.gate.toFixed(0) }} <i>%</i></b>
                </span>
                <input
                    type="range"
                    :value="scenario.gate"
                    min="0"
                    max="100"
                    step="1"
                    @input="$emit('update', 'gate', Number($event.target.value))"
                />
                <span class="rt-control-hint">4 孔闸门 · 联动泄槽水流</span>
            </label>

            <label class="rt-control">
                <span class="rt-control-label">
                    入库流量
                    <b>{{ scenario.inflow.toFixed(0) }} <i>m³/s</i></b>
                </span>
                <input
                    type="range"
                    :value="scenario.inflow"
                    min="0"
                    max="800"
                    step="10"
                    @input="$emit('update', 'inflow', Number($event.target.value))"
                />
                <span class="rt-control-hint">演示用上游来水假设</span>
            </label>
        </div>

        <div class="rt-stats">
            <div class="rt-stat">
                <span>当前库水位</span>
                <b>{{ readouts.level.toFixed(2) }}<i>m</i></b>
            </div>
            <div class="rt-stat">
                <span>库容（推算）</span>
                <b>{{ readouts.volume.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) }}<i>万m³</i></b>
            </div>
            <div class="rt-stat">
                <span>下泄流量</span>
                <b>{{ readouts.discharge.toFixed(0) }}<i>m³/s</i></b>
            </div>
            <div class="rt-stat">
                <span>汛限水位</span>
                <b>185.00<i>m</i></b>
            </div>
        </div>
    </section>
</template>

<script setup>
defineProps({
    scenario: { type: Object, required: true },
    readouts: { type: Object, required: true },
    dirty: { type: Boolean, default: false },
})
defineEmits(['update', 'reset'])
</script>

<style scoped>
.rt-scenario {
    position: absolute;
    left: 300px;
    right: 334px;
    bottom: 18px;
    padding: 14px 18px 12px;
    border-radius: 16px;
    border: 1px solid rgba(95, 227, 255, 0.16);
    background: linear-gradient(180deg, rgba(5, 20, 30, 0.86), rgba(4, 16, 24, 0.7));
    backdrop-filter: blur(16px);
    box-shadow: 0 18px 44px rgba(0, 0, 0, 0.36);
    color: #dff5ff;
    z-index: 9;
}
.rt-scenario-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
}
.rt-scenario-title {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 1px;
}
.rt-chip {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 9px;
    font-weight: 400;
    letter-spacing: 0.5px;
    border: 1px solid rgba(255, 180, 84, 0.4);
    background: rgba(70, 44, 10, 0.45);
    color: #ffc579;
}
.rt-chip.is-live {
    border-color: rgba(111, 227, 180, 0.32);
    background: rgba(12, 48, 36, 0.4);
    color: #7fe8bd;
}
.rt-reset {
    height: 24px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid rgba(95, 227, 255, 0.22);
    background: rgba(10, 38, 52, 0.5);
    color: #a9e6f8;
    font-size: 10px;
    letter-spacing: 0.5px;
    cursor: pointer;
    transition: all 0.16s ease;
}
.rt-reset:hover {
    border-color: rgba(95, 227, 255, 0.6);
    color: #fff;
}
.rt-controls {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 18px;
}
.rt-control {
    display: flex;
    flex-direction: column;
    gap: 6px;
}
.rt-control-label {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    font-size: 10px;
    letter-spacing: 0.5px;
    color: rgba(175, 220, 235, 0.78);
}
.rt-control-label b {
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 13px;
    font-weight: 600;
    color: #8fe9ff;
}
.rt-control-label b i {
    font-style: normal;
    font-size: 9px;
    font-weight: 400;
    color: rgba(160, 210, 228, 0.6);
    margin-left: 2px;
}
.rt-control input[type='range'] {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(90deg, rgba(95, 227, 255, 0.55), rgba(95, 227, 255, 0.12));
    outline: none;
    cursor: pointer;
}
.rt-control input[type='range']::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #bff4ff;
    border: 2px solid #2ba7c9;
    box-shadow: 0 0 12px rgba(95, 227, 255, 0.6);
    cursor: grab;
}
.rt-control input[type='range']::-moz-range-thumb {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #bff4ff;
    border: 2px solid #2ba7c9;
    box-shadow: 0 0 12px rgba(95, 227, 255, 0.6);
    cursor: grab;
}
.rt-control-hint {
    font-size: 8px;
    letter-spacing: 0.3px;
    color: rgba(140, 190, 210, 0.5);
}
.rt-stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-top: 11px;
    padding-top: 10px;
    border-top: 1px solid rgba(95, 227, 255, 0.1);
}
.rt-stat {
    display: flex;
    flex-direction: column;
    gap: 3px;
}
.rt-stat span {
    font-size: 9px;
    letter-spacing: 0.4px;
    color: rgba(145, 196, 215, 0.62);
}
.rt-stat b {
    font-family: 'SF Mono', Menlo, monospace;
    font-size: 14px;
    font-weight: 600;
    color: #cdf3ff;
}
.rt-stat b i {
    font-style: normal;
    font-size: 9px;
    font-weight: 400;
    margin-left: 3px;
    color: rgba(160, 210, 228, 0.55);
}
@media (max-width: 1180px) {
    .rt-scenario {
        left: 16px;
        right: 16px;
        bottom: 92px;
    }
}
</style>
