<template>
    <header class="rt-header" data-testid="hud-header">
        <div class="rt-brand">
            <div class="rt-logo" aria-hidden="true">
                <svg viewBox="0 0 32 32" fill="none"><path d="M5 19 13 7l6 9 4-5 5 8M4 24c4-3 8 3 12 0s8 3 12 0" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </div>
            <div>
                <h1 class="rt-title">{{ siteName }} <span>数字孪生</span></h1>
                <p class="rt-subtitle">{{ sceneLayer === 'real' ? 'SWISSTOPO / 瑞士罗桑大坝 · 非中国水库' : mode === 'platform' ? 'PLATFORM LIVE / 平台实时数据 · 场景为示意' : 'QINGSHAN RESERVOIR / 三维环境演示 · 模拟数据' }}</p>
            </div>
            <label v-if="sites.length > 1" class="rt-site-switch">水库
                <select :value="String(siteId ?? '')" data-testid="site-switch" aria-label="切换水库" @change="$emit('switch-site', Number($event.target.value))">
                    <option v-for="site in sites" :key="site.id" :value="String(site.id)">{{ site.name }}</option>
                </select>
            </label>
        </div>
        <div class="rt-header-state" :data-tone="status.tone" data-testid="scenario-status">
            <span class="rt-status-dot" aria-hidden="true" />
            <span>{{ status.label }}</span>
            <span class="rt-header-level">{{ level.toFixed(2) }} <small>m</small></span>
        </div>
        <div class="rt-actions">
            <span class="rt-quality" data-testid="quality-status" :data-quality="quality" :data-dpr="dpr">{{ qualityLabels[quality] || '自动' }} · DPR {{ dpr.toFixed(2) }}</span>
            <button v-if="realSceneAvailable" type="button" class="rt-btn rt-layer" :class="{ 'is-active': sceneLayer === 'real' }" :aria-pressed="sceneLayer === 'real'" data-testid="switch-real-scene" :title="sceneLayer === 'real' ? '切回程序化孪生模型，HUD 与读数不变' : '模型换成瑞士罗桑大坝公开数据，HUD 与读数不变'" @click="$emit('switch-real-scene')">{{ sceneLayer === 'real' ? '模拟孪生' : '实景模型' }}</button>
            <button type="button" class="rt-btn" data-testid="view-gauge" :disabled="sceneLayer === 'real'" :title="sceneLayer === 'real' ? '实景模型没有对应测点' : ''" @click="$emit('view-gauge')">上游水尺</button>
            <button type="button" class="rt-btn" data-testid="view-tailwater" :disabled="sceneLayer === 'real'" :title="sceneLayer === 'real' ? '实景模型没有对应测点' : ''" @click="$emit('view-tailwater')">下游水尺</button>
            <button type="button" class="rt-btn" data-testid="toggle-cruise" :disabled="sceneLayer === 'real'" :aria-pressed="cruise" :class="{ 'is-active': cruise }" :title="sceneLayer === 'real' ? '实景模型没有巡航路线' : ''" @click="$emit('toggle-cruise')">{{ cruise ? '停止巡航' : '场景巡航' }}</button>
            <button type="button" class="rt-btn" data-testid="toggle-narration" :disabled="sceneLayer === 'real'" :aria-pressed="narrating" :class="{ 'is-active': narrating }" :title="sceneLayer === 'real' ? '讲解词只对应程序化场景' : ''" @click="$emit('toggle-narration')">{{ narrating ? '结束讲解' : '讲解' }}</button>
            <button type="button" class="rt-btn" data-testid="reset-view" @click="$emit('reset-view')">复位视角</button>
            <button v-if="assistantAvailable" type="button" class="rt-btn" data-testid="open-assistant" @click="$emit('open-assistant')">问数</button>
            <a v-if="homeHref" class="rt-btn rt-home-link" :href="homeHref" data-testid="back-to-platform">返回平台</a>
            <button v-if="screenMode" type="button" class="rt-btn rt-exit" data-testid="back-to-console" @click="$emit('exit-screen')">返回后台</button>
            <!-- 时间和天气在原处（右下角场景面板）重复显示过一次，统一收进这条 HUD 头。 -->
            <div class="rt-clock"><span v-if="sceneLayer !== 'real'">{{ daylightLabel || '场景' }} · {{ weatherLabel || '天气未知' }}</span><time data-testid="hud-clock">{{ clock }}</time></div>
        </div>
    </header>
</template>

<script setup>
defineProps({
    clock: { type: String, default: '' },
    level: { type: Number, default: 0 },
    status: { type: Object, default: () => ({ label: '情景平稳', tone: 'normal' }) },
    cruise: { type: Boolean, default: false },
    quality: { type: String, default: 'auto' },
    dpr: { type: Number, default: 1 },
    mode: { type: String, default: 'demo' },
    siteName: { type: String, default: '青山水库' },
    homeHref: { type: String, default: '' },
    screenMode: { type: Boolean, default: false },
    weatherLabel: { type: String, default: '' },
    daylightLabel: { type: String, default: '' },
    sites: { type: Array, default: () => [] },
    siteId: { type: Number, default: null },
    assistantAvailable: { type: Boolean, default: false },
    narrating: { type: Boolean, default: false },
    realSceneAvailable: { type: Boolean, default: false },
    sceneLayer: { type: String, default: 'sim' },
})
const qualityLabels = { auto: '自动画质', balanced: '均衡画质', high: '高清画质' }
defineEmits(['toggle-cruise', 'reset-view', 'view-gauge', 'view-tailwater', 'exit-screen', 'switch-site', 'open-assistant', 'toggle-narration', 'switch-real-scene'])
</script>
