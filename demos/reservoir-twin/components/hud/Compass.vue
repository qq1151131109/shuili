<template>
    <div class="rt-compass" data-testid="compass" aria-label="指北针：模型北向">
        <svg viewBox="0 0 48 48" role="img" :aria-label="`模型北向，偏移 ${offset} 度`" :style="{ transform: `rotate(${offset}deg)` }">
            <circle cx="24" cy="24" r="21" fill="rgba(8, 24, 34, .72)" stroke="rgba(179, 206, 207, .35)" />
            <path d="M24 7 L29 26 L24 22 L19 26 Z" fill="#5fe3ff" />
            <path d="M24 41 L19 26 L24 30 L29 26 Z" fill="rgba(179, 206, 207, .55)" />
        </svg>
        <span>北</span>
    </div>
</template>

<script setup>
import { computed } from 'vue'
import { SITE_CONFIG } from '../../data/site'

// 场景约定 +X 东、-Z 北；SITE_CONFIG.northOffsetDeg 是模型北向从 -Z 向 +X 的旋转角。
const offset = computed(() => Number(SITE_CONFIG.northOffsetDeg) || 0)
</script>

<style scoped>
.rt-compass { position: absolute; left: 24px; bottom: 42px; z-index: 2; width: 46px; display: grid; justify-items: center; gap: 2px; pointer-events: none; }
.rt-compass svg { display: block; width: 46px; height: 46px; filter: drop-shadow(0 1px 3px rgba(0, 0, 0, .5)); }
.rt-compass span { font-size: 9px; letter-spacing: .12em; color: #cad7d8; text-shadow: 0 1px 3px #102330; }
@media (max-width: 900px) {
    .rt-compass { left: 14px; bottom: 34px; width: 38px; }
    .rt-compass svg { width: 38px; height: 38px; }
}
</style>
